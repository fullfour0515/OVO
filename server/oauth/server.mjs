// OVO Claude OAuth 服务：面板登录（授权码 + PKCE，粘贴 code#state）+ 凭证保管/自动刷新
// + 按 Kelivo 复刻的 Claude Code 指纹改写聊天代理。
// 所有发往 Anthropic 的请求一律经本机住宅代理（HttpProxyAgent）出站，代理挂了就失败，绝不直连。
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { timingSafeEqual } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import {
    ACCOUNT_BETAS, AUTHORIZE_BASE, BOOTSTRAP_URL, CLIENT_ID, COUNT_TOKENS_URL, EXCHANGE_URL, LOGIN_SCOPE,
    MESSAGES_URL, MODELS_URL, OAUTH_BETAS, OAUTH_CACHE_CONTROL, PROFILE_URL, REDIRECT_URI, REFRESH_SCOPE, REFRESH_URL,
    USAGE_URL,
    adoptRequiredClaudeCodeVersion, applyAnthropicMessagesProtocolConstraints, applyOutputLimits, claudeOAuthHeaders,
    credentialsFromTokenResponse, decodeResponseToolNames, decodeToolName, encodeClaudeOAuthRequest,
    isRevokedBearer, oauthErrorValue, oauthRandomString, parseAuthorizationCode, parseClaudeOAuthUsage, pkceChallenge, versionState,
} from './claude-oauth.mjs';
import { HttpProxyAgent } from './proxy-agent.mjs';

const PENDING_TTL_MS = 10 * 60 * 1000;
const REFRESH_LEEWAY_MS = 5 * 60 * 1000; // 对齐 Kelivo：Claude 提前 5 分钟刷新

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}
class LoginRequiredError extends Error {
    constructor(message = '登录已失效，请在面板里重新登录') { super(message); this.loginRequired = true; }
}

function parseJsonSafe(text) {
    try { return JSON.parse(text); } catch { return null; }
}

// ---------- 凭证存储（0600 文件，原子写） ----------

class CredentialStore {
    constructor(file) {
        this.file = file;
    }
    load() {
        try {
            const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            return data && typeof data === 'object' && data.accessToken ? data : null;
        } catch { return null; }
    }
    save(credentials) {
        fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
        const tmp = `${this.file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(credentials, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, this.file);
        fs.chmodSync(this.file, 0o600);
    }
    clear() {
        try { fs.unlinkSync(this.file); } catch { /* 不存在就算了 */ }
    }
}

// ---------- 提示缓存设置存储（同凭证的 0600 原子写；file 为 null 时只存内存，供测试） ----------

export const DEFAULT_CACHE_SETTINGS = { promptCacheEnabled: true, promptCacheTtl: '1h' };

export function normalizeCacheSettings(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
        promptCacheEnabled: typeof source.promptCacheEnabled === 'boolean'
            ? source.promptCacheEnabled : DEFAULT_CACHE_SETTINGS.promptCacheEnabled,
        promptCacheTtl: source.promptCacheTtl === '5m' || source.promptCacheTtl === '1h'
            ? source.promptCacheTtl : DEFAULT_CACHE_SETTINGS.promptCacheTtl,
    };
}

export class SettingsStore {
    constructor(file) {
        this.file = file ?? null;
        this.memory = null;
    }
    load() {
        if (!this.file) return normalizeCacheSettings(this.memory);
        try { return normalizeCacheSettings(JSON.parse(fs.readFileSync(this.file, 'utf8'))); }
        catch { return { ...DEFAULT_CACHE_SETTINGS }; }
    }
    save(settings) {
        const normalized = normalizeCacheSettings(settings);
        if (!this.file) { this.memory = normalized; return normalized; }
        fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
        const tmp = `${this.file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, this.file);
        fs.chmodSync(this.file, 0o600);
        return normalized;
    }
}

// ---------- 经住宅代理的 Anthropic 请求 ----------

function decompressStream(res) {
    const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
    if (encoding === 'gzip') return { stream: res.pipe(zlib.createGunzip()), decoded: true };
    if (encoding === 'deflate') return { stream: res.pipe(zlib.createInflate()), decoded: true };
    return { stream: res, decoded: false };
}

function collectStream(stream) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        stream.on('data', chunk => chunks.push(chunk));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
    });
}

// SSE 流式响应里的 tool_use 名字解码（逐行改写 content_block_start 事件）
class SseToolNameDecoder extends Transform {
    constructor() {
        super();
        this.decoder = new StringDecoder('utf8');
        this.rest = '';
    }
    _transform(chunk, _encoding, callback) {
        this.rest += this.decoder.write(chunk);
        let index;
        while ((index = this.rest.indexOf('\n')) >= 0) {
            const line = this.rest.slice(0, index + 1);
            this.rest = this.rest.slice(index + 1);
            this.push(this.rewriteLine(line));
        }
        callback();
    }
    _flush(callback) {
        this.rest += this.decoder.end();
        if (this.rest) this.push(this.rewriteLine(this.rest));
        this.rest = '';
        callback();
    }
    rewriteLine(line) {
        const trimmed = line.trimEnd();
        if (!trimmed.startsWith('data:')) return line;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') return line;
        try {
            const event = JSON.parse(payload);
            const block = event?.content_block;
            if (event?.type === 'content_block_start' && block?.type === 'tool_use' && typeof block.name === 'string') {
                block.name = decodeToolName(block.name);
                return `data: ${JSON.stringify(event)}\n`;
            }
        } catch { /* 不是 JSON 的 data 行原样透传 */ }
        return line;
    }
}

// ---------- OpenAI 兼容层 ----------
// OVO 主 API 表单没有协议字段（apiProtocol 只存在于多节点路由的节点配置），
// 主线路默认用 OpenAI 方言发 /v1/chat/completions。这里把 OpenAI 入参翻译成
// Anthropic 后走与 /v1/messages 完全相同的整形与上游链，响应再翻译回 OpenAI 形状。

function openAiCacheControl(part) {
    return part && typeof part === 'object' && part.cache_control && typeof part.cache_control === 'object'
        ? { cache_control: part.cache_control } : {};
}

function openAiContentToBlocks(content) {
    if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
    if (!Array.isArray(content)) return [];
    const blocks = [];
    for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string') {
            blocks.push({ type: 'text', text: part.text, ...openAiCacheControl(part) });
        } else if (part.type === 'image_url' && part.image_url && typeof part.image_url.url === 'string') {
            const url = part.image_url.url;
            const dataMatch = /^data:([^;,]+);base64,(.+)$/s.exec(url);
            if (dataMatch) blocks.push({ type: 'image', source: { type: 'base64', media_type: dataMatch[1], data: dataMatch[2] }, ...openAiCacheControl(part) });
            else blocks.push({ type: 'image', source: { type: 'url', url }, ...openAiCacheControl(part) });
        }
        // input_audio / file 等 Anthropic 不收的 part 跳过
    }
    return blocks;
}

export function openAiToAnthropicBody(body) {
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) {
        throw new HttpError(400, 'OpenAI 请求体缺少 messages 数组');
    }
    const out = { model: typeof body.model === 'string' && body.model ? body.model : 'claude-opus-4-6', messages: [] };
    const maxTokens = typeof body.max_tokens === 'number' ? body.max_tokens
        : typeof body.max_completion_tokens === 'number' ? body.max_completion_tokens : undefined;
    if (maxTokens !== undefined) out.max_tokens = maxTokens;
    if (typeof body.temperature === 'number') out.temperature = body.temperature;
    if (typeof body.top_p === 'number') out.top_p = body.top_p;
    if (body.stop != null) out.stop_sequences = (Array.isArray(body.stop) ? body.stop : [body.stop]).map(String);
    if (body.stream === true) out.stream = true;
    if (body.thinking && typeof body.thinking === 'object') out.thinking = body.thinking;

    const systemBlocks = [];
    const pushMessage = (role, blocks) => {
        const content = blocks.length ? blocks : [{ type: 'text', text: '' }];
        const last = out.messages[out.messages.length - 1];
        if (last && last.role === role && Array.isArray(last.content)) last.content.push(...content);
        else out.messages.push({ role, content });
    };
    for (const message of body.messages) {
        if (!message || typeof message !== 'object') continue;
        if (message.role === 'system' || message.role === 'developer') {
            systemBlocks.push(...openAiContentToBlocks(message.content));
        } else if (message.role === 'user') {
            pushMessage('user', openAiContentToBlocks(message.content));
        } else if (message.role === 'assistant') {
            const blocks = openAiContentToBlocks(message.content);
            for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
                if (!call || call.type !== 'function' || !call.function) continue;
                let input = {};
                try { input = JSON.parse(call.function.arguments || '{}'); } catch { input = {}; }
                blocks.push({
                    type: 'tool_use',
                    id: String(call.id || `toolu_${out.messages.length}`),
                    name: String(call.function.name || ''),
                    input: input && typeof input === 'object' ? input : {},
                });
            }
            pushMessage('assistant', blocks);
        } else if (message.role === 'tool' || message.role === 'function') {
            const resultBlocks = openAiContentToBlocks(message.content);
            pushMessage('user', [{
                type: 'tool_result',
                tool_use_id: String(message.tool_call_id || message.name || ''),
                content: typeof message.content === 'string' ? message.content : (resultBlocks.length ? resultBlocks : ''),
            }]);
        }
    }
    if (systemBlocks.length) {
        out.system = systemBlocks.every(b => b.type === 'text' && !b.cache_control)
            ? systemBlocks.map(b => b.text).join('\n')
            : systemBlocks;
    }
    if (Array.isArray(body.tools)) {
        out.tools = body.tools
            .filter(t => t && t.type === 'function' && t.function && typeof t.function.name === 'string')
            .map(t => ({
                name: t.function.name,
                description: typeof t.function.description === 'string' ? t.function.description : '',
                input_schema: t.function.parameters && typeof t.function.parameters === 'object' ? t.function.parameters : { type: 'object' },
                ...(t.cache_control && typeof t.cache_control === 'object' ? { cache_control: t.cache_control } : {}),
            }));
    }
    if (body.tool_choice != null) {
        const tc = body.tool_choice;
        if (tc === 'auto') out.tool_choice = { type: 'auto' };
        else if (tc === 'none') out.tool_choice = { type: 'none' };
        else if (tc === 'required') out.tool_choice = { type: 'any' };
        else if (tc && typeof tc === 'object' && tc.function && typeof tc.function.name === 'string') out.tool_choice = { type: 'tool', name: tc.function.name };
        else if (tc && typeof tc === 'object' && typeof tc.name === 'string') out.tool_choice = { type: 'tool', name: tc.name };
    }
    return out;
}

// Anthropic usage 里 input_tokens 不含缓存部分；OpenAI 的 prompt_tokens 含缓存总量，
// cached_tokens 放缓存命中量（OVO 的 token-stats 靠 prompt_tokens_details.cached_tokens 判断缓存）
export function openAiUsage(usage) {
    const u = usage && typeof usage === 'object' ? usage : {};
    const input = u.input_tokens ?? 0;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cacheCreation = u.cache_creation_input_tokens ?? 0;
    const output = u.output_tokens ?? 0;
    const promptTokens = input + cacheRead + cacheCreation;
    return {
        prompt_tokens: promptTokens,
        completion_tokens: output,
        total_tokens: promptTokens + output,
        prompt_tokens_details: { cached_tokens: cacheRead },
        cache_creation_input_tokens: cacheCreation,
    };
}

const OPENAI_FINISH_REASONS = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls', pause_turn: 'stop', refusal: 'stop' };

export function anthropicToOpenAiResponse(data) {
    const content = Array.isArray(data?.content) ? data.content : [];
    let text = '';
    const toolCalls = [];
    for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') text += block.text;
        else if (block.type === 'tool_use') {
            toolCalls.push({
                id: String(block.id || ''),
                type: 'function',
                function: { name: decodeToolName(String(block.name || '')), arguments: JSON.stringify(block.input ?? {}) },
            });
        }
    }
    const message = { role: 'assistant', content: text };
    if (toolCalls.length) message.tool_calls = toolCalls;
    return {
        id: typeof data?.id === 'string' ? data.id : `chatcmpl-${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: typeof data?.model === 'string' ? data.model : '',
        choices: [{ index: 0, message, finish_reason: OPENAI_FINISH_REASONS[data?.stop_reason] || 'stop' }],
        usage: openAiUsage(data?.usage),
    };
}

// Anthropic SSE → OpenAI chunk SSE：文本增量直转，tool_use 转 tool_calls 增量，
// thinking 转 reasoning_content；结束时带 finish_reason，include_usage 时补一条 usage chunk
export class AnthropicSseToOpenAi extends Transform {
    constructor({ includeUsage = false } = {}) {
        super();
        this.includeUsage = includeUsage;
        this.buffer = '';
        this.id = `chatcmpl-${Date.now()}`;
        this.model = '';
        this.created = Math.floor(Date.now() / 1000);
        this.toolIndexByBlock = new Map();
        this.nextToolIndex = 0;
        this.finishReason = null;
        this.usage = {};
        this.sentRole = false;
        this.finished = false;
    }

    chunk(delta, finishReason = null) {
        const payload = { id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [{ index: 0, delta, finish_reason: finishReason }] };
        return `data: ${JSON.stringify(payload)}\n\n`;
    }

    _transform(data, _encoding, callback) {
        this.buffer += data.toString('utf8');
        let out = '';
        let idx;
        while ((idx = this.buffer.indexOf('\n\n')) >= 0) {
            const rawEvent = this.buffer.slice(0, idx);
            this.buffer = this.buffer.slice(idx + 2);
            out += this.handleEvent(rawEvent);
        }
        callback(null, out || undefined);
    }

    _flush(callback) {
        let out = '';
        if (this.buffer.trim()) out += this.handleEvent(this.buffer);
        this.buffer = '';
        out += this.finish();
        callback(null, out || undefined);
    }

    handleEvent(rawEvent) {
        const dataLine = rawEvent.split('\n').find(line => line.startsWith('data:'));
        if (!dataLine) return '';
        let event;
        try { event = JSON.parse(dataLine.slice(5).trim()); } catch { return ''; }
        if (!event || typeof event !== 'object') return '';
        switch (event.type) {
            case 'message_start': {
                const msg = event.message || {};
                if (typeof msg.id === 'string') this.id = msg.id;
                if (typeof msg.model === 'string') this.model = msg.model;
                if (msg.usage && typeof msg.usage === 'object') Object.assign(this.usage, msg.usage);
                if (!this.sentRole) { this.sentRole = true; return this.chunk({ role: 'assistant', content: '' }); }
                return '';
            }
            case 'content_block_start': {
                const block = event.content_block || {};
                if (block.type === 'tool_use') {
                    const toolIndex = this.nextToolIndex++;
                    this.toolIndexByBlock.set(event.index, toolIndex);
                    return this.chunk({ tool_calls: [{ index: toolIndex, id: String(block.id || ''), type: 'function', function: { name: decodeToolName(String(block.name || '')), arguments: '' } }] });
                }
                return '';
            }
            case 'content_block_delta': {
                const delta = event.delta || {};
                if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) return this.chunk({ content: delta.text });
                if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) return this.chunk({ reasoning_content: delta.thinking });
                if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && delta.partial_json) {
                    const toolIndex = this.toolIndexByBlock.get(event.index) ?? 0;
                    return this.chunk({ tool_calls: [{ index: toolIndex, function: { arguments: delta.partial_json } }] });
                }
                return '';
            }
            case 'message_delta': {
                if (event.usage && typeof event.usage === 'object') Object.assign(this.usage, event.usage);
                if (event.delta && typeof event.delta.stop_reason === 'string') this.finishReason = OPENAI_FINISH_REASONS[event.delta.stop_reason] || 'stop';
                return '';
            }
            case 'message_stop':
                return this.finish();
            default:
                return '';
        }
    }

    finish() {
        if (this.finished) return '';
        this.finished = true;
        let out = this.chunk({}, this.finishReason || 'stop');
        if (this.includeUsage) {
            const payload = { id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [], usage: openAiUsage(this.usage) };
            out += `data: ${JSON.stringify(payload)}\n\n`;
        }
        return `${out}data: [DONE]\n\n`;
    }
}

export function createOAuthServer(config) {
    const { panelToken, allowedOrigins, store } = config;
    if (!panelToken) throw new Error('PANEL_TOKEN 不能为空');
    if (!Array.isArray(allowedOrigins) || !allowedOrigins.length) throw new Error('ALLOWED_ORIGINS 不能为空');
    if (!config.proxyUrl) throw new Error('PROXY_URL 不能为空：发往 Anthropic 的请求必须经住宅代理');
    const agent = new HttpProxyAgent(config.proxyUrl);
    const settingsStore = config.settingsStore ?? new SettingsStore(null);
    const getCacheSettings = () => settingsStore.load();
    // 设置 → encode 用的 cache_control：关 → null（不打断点）；1h → 带 ttl；5m → 默认 ephemeral
    function cacheControlFor(settings) {
        if (!settings.promptCacheEnabled) return null;
        return settings.promptCacheTtl === '1h' ? OAUTH_CACHE_CONTROL : { type: 'ephemeral' };
    }

    function rawRequest(urlString, { method = 'GET', headers = {}, body = null, timeoutMs = 30000 } = {}) {
        return new Promise((resolve, reject) => {
            const url = new URL(urlString);
            const req = https.request({
                method, hostname: url.hostname, port: 443,
                path: url.pathname + url.search, headers, agent, timeout: timeoutMs,
            }, resolve);
            req.on('timeout', () => req.destroy(new Error('上游请求超时')));
            req.on('error', reject);
            if (body) req.write(body);
            req.end();
        });
    }

    // 对齐 OAuthWire.request：默认 Accept: application/json，JSON 体带 Content-Type，不跟随重定向
    async function wireRequest(urlString, { headers = {}, json = null, timeoutMs = 30000 } = {}) {
        const finalHeaders = { Accept: 'application/json', ...headers };
        let body = null;
        if (json != null) {
            finalHeaders['Content-Type'] = 'application/json';
            body = JSON.stringify(json);
        }
        const res = await rawRequest(urlString, { method: json != null || body ? 'POST' : 'GET', headers: finalHeaders, body, timeoutMs });
        const { stream } = decompressStream(res);
        const buffer = await collectStream(stream);
        const text = buffer.toString('utf8');
        const data = parseJsonSafe(text);
        return {
            status: res.statusCode,
            ok: res.statusCode >= 200 && res.statusCode < 300,
            data: data && typeof data === 'object' ? data : {},
            errorText: text,
            headers: res.headers,
        };
    }

    // ---------- OAuth 流程 ----------

    let pending = null; // { verifier, state, createdAt }

    function buildAuthorizeUrl() {
        const verifier = oauthRandomString(32);
        const state = oauthRandomString(24);
        pending = { verifier, state, createdAt: Date.now() };
        const params = new URLSearchParams({
            client_id: CLIENT_ID,
            response_type: 'code',
            redirect_uri: REDIRECT_URI,
            scope: LOGIN_SCOPE,
            code_challenge: pkceChallenge(verifier),
            code_challenge_method: 'S256',
            state,
            code: 'true',
        });
        return `${AUTHORIZE_BASE}?${params.toString()}`;
    }

    async function fillIdentity(credentials, includeOrganization) {
        if (credentials.accountId && credentials.email && (!includeOrganization || credentials.organizationId)) return credentials;
        try {
            const result = await wireRequest(BOOTSTRAP_URL, {
                headers: {
                    Accept: 'application/json, text/plain, */*',
                    Authorization: `Bearer ${credentials.accessToken}`,
                    'Content-Type': 'application/json',
                    'User-Agent': `claude-code/${versionState.current}`,
                    'anthropic-beta': 'oauth-2025-04-20',
                },
            });
            if (!result.ok) return credentials;
            const account = result.data.oauth_account && typeof result.data.oauth_account === 'object' ? result.data.oauth_account : {};
            const str = v => (typeof v === 'string' && v.trim() ? v : null);
            return {
                ...credentials,
                accountId: credentials.accountId ?? str(account.account_uuid),
                email: credentials.email ?? str(account.account_email),
                organizationId: includeOrganization ? (credentials.organizationId ?? str(account.organization_uuid)) : credentials.organizationId,
                organizationName: includeOrganization ? (credentials.organizationName ?? str(account.organization_name)) : credentials.organizationName,
            };
        } catch { return credentials; }
    }

    async function fetchPlan(credentials) {
        try {
            const result = await wireRequest(PROFILE_URL, {
                headers: {
                    Authorization: `Bearer ${credentials.accessToken}`,
                    Accept: 'application/json, text/plain, */*',
                    'Accept-Encoding': 'gzip',
                    'Content-Type': 'application/json',
                    'User-Agent': `claude-cli/${versionState.current} (external, cli)`,
                    'anthropic-beta': ACCOUNT_BETAS.join(','),
                },
                timeoutMs: 5000,
            });
            if (!result.ok) return null;
            const organization = result.data.organization && typeof result.data.organization === 'object' ? result.data.organization : {};
            const type = typeof organization.organization_type === 'string' ? organization.organization_type.toLowerCase() : null;
            const plan = { claude_team: 'Team', claude_max: 'Max', claude_pro: 'Pro', claude_enterprise: 'Enterprise' }[type] ?? null;
            if (!plan) return null;
            const tier = typeof organization.rate_limit_tier === 'string' ? organization.rate_limit_tier.toLowerCase() : '';
            const multiplier = /(?:^|_)max_(\d+x)(?:_|$)/.exec(tier)?.[1];
            return multiplier ? `${plan} ${multiplier}` : plan;
        } catch { return null; }
    }

    async function exchangeCode(pasted) {
        if (!pending || Date.now() - pending.createdAt > PENDING_TTL_MS) {
            throw new HttpError(400, '授权流程已过期，请重新点「登录」');
        }
        const code = parseAuthorizationCode(pasted, pending.state);
        if (!code) throw new HttpError(400, '授权码无效（和这次登录对不上），请重新点「登录」再粘一次');
        const response = await wireRequest(EXCHANGE_URL, {
            json: {
                grant_type: 'authorization_code',
                client_id: CLIENT_ID,
                code,
                state: pending.state,
                redirect_uri: REDIRECT_URI,
                code_verifier: pending.verifier,
            },
        });
        if (!response.ok) {
            const detail = oauthErrorValue(response.data) || `HTTP ${response.status}`;
            throw new HttpError(502, `换令牌失败：${detail}（授权码多半已用过或过期，重新登录再粘一次）`);
        }
        let credentials;
        try {
            credentials = credentialsFromTokenResponse(response.data, null);
        } catch {
            throw new HttpError(502, '令牌响应不完整，请重新登录');
        }
        credentials = await fillIdentity(credentials, true);
        const plan = await fetchPlan(credentials);
        if (plan) credentials.plan = plan;
        store.save(credentials);
        pending = null;
        return credentials;
    }

    let refreshInFlight = null;
    async function refreshCredentials(stored) {
        if (refreshInFlight) return refreshInFlight;
        refreshInFlight = (async () => {
            const attempt = withScope => wireRequest(REFRESH_URL, {
                json: {
                    grant_type: 'refresh_token',
                    client_id: CLIENT_ID,
                    refresh_token: stored.refreshToken,
                    ...(withScope ? { scope: REFRESH_SCOPE } : {}),
                },
                headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'axios/1.15.2' },
            });
            let response = await attempt(true);
            if (response.status === 400 && oauthErrorValue(response.data) === 'invalid_scope') {
                response = await attempt(false);
            }
            if (!response.ok) {
                const description = response.data.error_description
                    ?? (response.data.error && typeof response.data.error === 'object' ? response.data.error.error_description : null);
                const loginRequired = (response.status === 400 || response.status === 401)
                    && oauthErrorValue(response.data) === 'invalid_grant'
                    && description !== 'account_on_hold';
                if (loginRequired) {
                    store.save({ ...stored, requiresLogin: true });
                    throw new LoginRequiredError();
                }
                throw new HttpError(502, `刷新令牌失败：${oauthErrorValue(response.data) || `HTTP ${response.status}`}`);
            }
            let credentials = credentialsFromTokenResponse(response.data, stored);
            credentials = await fillIdentity(credentials, false);
            store.save(credentials);
            return credentials;
        })();
        try { return await refreshInFlight; } finally { refreshInFlight = null; }
    }

    // 对齐 ProviderOAuthService.resolve：未到期直接用；剩 <5 分钟（或强制）才刷新
    async function resolveCredentials({ force = false } = {}) {
        const credentials = store.load();
        if (!credentials || credentials.requiresLogin) throw new LoginRequiredError('尚未登录 Claude 官方账号');
        if (!force && Date.now() + REFRESH_LEEWAY_MS < Date.parse(credentials.expiresAt)) return credentials;
        try {
            return await refreshCredentials(credentials);
        } catch (error) {
            // 临时失败且旧令牌还没过期：先用旧的顶着（对齐 Kelivo 的延期重试行为）
            if (!error.loginRequired && Date.parse(credentials.expiresAt) > Date.now()) return credentials;
            throw error;
        }
    }

    function publicStatus(credentials) {
        if (!credentials) return { loggedIn: false };
        return {
            loggedIn: !credentials.requiresLogin,
            requiresLogin: !!credentials.requiresLogin,
            email: credentials.email ?? null,
            plan: credentials.plan ?? null,
            organizationName: credentials.organizationName ?? null,
            expiresAt: credentials.expiresAt,
        };
    }

    // ---------- 聊天代理 ----------

    function buildAttempt(credentials, incomingHeaders, originalBody, { countTokens = false } = {}) {
        const headers = claudeOAuthHeaders(credentials);
        // 对齐拦截器：先把原请求的 anthropic-beta 并进来（encode 里还会再并一次并加缓存 beta）
        const incomingBeta = incomingHeaders['anthropic-beta'];
        if (incomingBeta) {
            const union = new Set([...OAUTH_BETAS, ...String(incomingBeta).split(',').map(v => v.trim()).filter(Boolean)]);
            union.delete('context-1m-2025-08-07');
            headers['anthropic-beta'] = [...union].join(',');
        }
        if (incomingHeaders['x-claude-code-session-id']) headers['X-Claude-Code-Session-Id'] = incomingHeaders['x-claude-code-session-id'];
        const working = structuredClone(originalBody);
        if (countTokens) {
            // count_tokens 上游只收 model/messages/system/tools/tool_choice/thinking，
            // 其余字段（OVO 会带上 stream/temperature/metadata 等）一律白名单剥掉再整形，
            // 保证 cch 对最终请求体自洽、不会触发 Extra inputs are not permitted
            const allowed = {};
            for (const key of ['model', 'messages', 'system', 'tools', 'tool_choice', 'thinking']) {
                if (key in working) allowed[key] = working[key];
            }
            const payload = encodeClaudeOAuthRequest(allowed, credentials, headers, credentials.sessionId, cacheControlFor(getCacheSettings()), { omitMetadata: true });
            return { headers, payload };
        }
        applyOutputLimits(working);
        // 对齐 Kelivo 构建顺序：输出钳制之后、编码之前过一遍协议约束
        //（带 thinking 的请求删 temperature/top_k 等，不改写用户设定的值本身）
        applyAnthropicMessagesProtocolConstraints(working);
        const payload = encodeClaudeOAuthRequest(working, credentials, headers, credentials.sessionId, cacheControlFor(getCacheSettings()));
        return { headers, payload };
    }

    function forwardHeaders(res, { decoded = false, dropContentLength = false } = {}) {
        const out = {};
        for (const [key, value] of Object.entries(res.headers)) {
            if (['connection', 'transfer-encoding', 'keep-alive'].includes(key)) continue;
            if (decoded && key === 'content-encoding') continue;
            if ((decoded || dropContentLength) && key === 'content-length') continue;
            out[key] = value;
        }
        return out;
    }

    async function handleMessages(req, res, rawBody) {
        let originalBody;
        try { originalBody = JSON.parse(rawBody.toString('utf8')); } catch { throw new HttpError(400, '请求体不是合法 JSON'); }
        if (!originalBody || typeof originalBody !== 'object') throw new HttpError(400, '请求体必须是 JSON 对象');
        let credentials;
        try {
            credentials = await resolveCredentials();
        } catch (error) {
            if (error.loginRequired) {
                return sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: '尚未登录 Claude 官方账号（OAuth）：请先在 API 设置顶部的面板完成登录' } });
            }
            throw error;
        }
        let refreshed = false;
        let retriedVersion = false;
        while (true) {
            const requestVersion = versionState.current;
            const { headers, payload } = buildAttempt(credentials, req.headers, originalBody);
            const upstream = await rawRequest(MESSAGES_URL, {
                method: 'POST', headers, body: payload, timeoutMs: 620000,
            });
            const status = upstream.statusCode;
            if (status !== 400 && status !== 401 && status !== 403) {
                const contentType = String(upstream.headers['content-type'] || '');
                const { stream, decoded } = decompressStream(upstream);
                req.on('close', () => stream.destroy());
                if (contentType.includes('text/event-stream')) {
                    res.writeHead(status, forwardHeaders(upstream, { decoded, dropContentLength: true }));
                    stream.pipe(new SseToolNameDecoder()).pipe(res);
                } else if (contentType.includes('application/json')) {
                    const buffer = await collectStream(stream);
                    let data = parseJsonSafe(buffer.toString('utf8'));
                    if (data) {
                        data = decodeResponseToolNames(data);
                        const text = JSON.stringify(data);
                        res.writeHead(status, { ...forwardHeaders(upstream, { decoded: true }), 'content-type': 'application/json' });
                        res.end(text);
                    } else {
                        res.writeHead(status, forwardHeaders(upstream, { decoded }));
                        res.end(buffer);
                    }
                } else {
                    res.writeHead(status, forwardHeaders(upstream, { decoded }));
                    stream.pipe(res);
                }
                return;
            }
            const { stream } = decompressStream(upstream);
            const buffer = await collectStream(stream);
            const text = buffer.toString('utf8');
            if (status === 400 && !retriedVersion && adoptRequiredClaudeCodeVersion(text, requestVersion)) {
                retriedVersion = true;
                continue; // 从原始 body 重建，版本/指纹/cch 一起更新
            }
            const rejected = status === 401 || (status === 403 && isRevokedBearer(parseJsonSafe(text) ?? text));
            if (!rejected || refreshed) {
                res.writeHead(status, { ...forwardHeaders(upstream, { decoded: true }), 'content-length': buffer.length });
                res.end(buffer);
                return;
            }
            try {
                credentials = await resolveCredentials({ force: true });
            } catch (error) {
                if (error.loginRequired) {
                    return sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: '登录已失效，请在面板里重新登录' } });
                }
                throw error;
            }
            refreshed = true;
        }
    }

    // 瞬时网络错误（ECONNRESET / socket hang up / 超时）：陈旧 keep-alive socket 被
    // 对端关闭后复用就会踩中。已在代理层禁用 keep-alive（每次新连接）；GET 类请求
    // （models / usage）再兜一层：瞬时错误隔 300ms 重试一次。聊天 POST 不用，避免重复发送。
    const TRANSIENT_ERROR_CODES = new Set(['ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN']);
    function isTransientUpstreamError(error) {
        if (!error) return false;
        if (TRANSIENT_ERROR_CODES.has(error.code)) return true;
        return /socket hang up|ECONNRESET|ETIMEDOUT|上游请求超时/i.test(String(error.message || ''));
    }
    async function wireRequestGetWithRetry(urlString, options) {
        try {
            return await wireRequest(urlString, options);
        } catch (error) {
            if (!isTransientUpstreamError(error)) throw error;
            await new Promise(resolve => setTimeout(resolve, 300));
            return wireRequest(urlString, options);
        }
    }
    async function fetchModelsPage(urlString, headers) {
        return wireRequestGetWithRetry(urlString, { headers });
    }

    let modelsCache = null; // { token, at, rows }
    async function handleModels(res) {
        let credentials;
        try {
            credentials = await resolveCredentials();
        } catch (error) {
            if (error.loginRequired) {
                return sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: '尚未登录 Claude 官方账号（OAuth）：请先在 API 设置顶部的面板完成登录' } });
            }
            throw error;
        }
        if (modelsCache && modelsCache.token === credentials.accessToken && Date.now() - modelsCache.at < 60 * 1000) {
            const rows = modelsCache.rows;
            return sendJson(res, 200, { data: rows, has_more: false, first_id: rows[0]?.id ?? null, last_id: rows[rows.length - 1]?.id ?? null });
        }
        const rows = [];
        const seenCursors = new Set();
        let cursor = null;
        while (true) {
            const url = new URL(MODELS_URL);
            url.searchParams.set('limit', '1000');
            if (cursor) url.searchParams.set('after_id', cursor);
            const response = await fetchModelsPage(url.toString(), {
                Authorization: `Bearer ${credentials.accessToken}`,
                'anthropic-version': '2023-06-01',
                'anthropic-beta': ACCOUNT_BETAS.join(','),
                'anthropic-dangerous-direct-browser-access': 'true',
            });
            if (!response.ok) return sendJson(res, response.status, parseJsonSafe(response.errorText) ?? { error: '上游模型列表请求失败' });
            if (!Array.isArray(response.data.data)) throw new HttpError(502, '模型列表响应不合法');
            rows.push(...response.data.data);
            if (response.data.has_more !== true) break;
            cursor = typeof response.data.last_id === 'string' ? response.data.last_id : null;
            if (!cursor || seenCursors.has(cursor)) throw new HttpError(502, '模型列表分页异常');
            seenCursors.add(cursor);
        }
        modelsCache = { token: credentials.accessToken, at: Date.now(), rows };
        return sendJson(res, 200, { data: rows, has_more: false, first_id: rows[0]?.id ?? null, last_id: rows[rows.length - 1]?.id ?? null });
    }

    // ---------- OpenAI 兼容入口：翻译后走 buildAttempt 同一条整形/上游链 ----------
    async function handleChatCompletions(req, res, rawBody) {
        let openAiBody;
        try { openAiBody = JSON.parse(rawBody.toString('utf8')); } catch { throw new HttpError(400, '请求体不是合法 JSON'); }
        const anthropicBody = openAiToAnthropicBody(openAiBody);
        const wantStream = anthropicBody.stream === true;
        const includeUsage = openAiBody.stream_options?.include_usage === true;
        let credentials;
        try {
            credentials = await resolveCredentials();
        } catch (error) {
            if (error.loginRequired) {
                return sendJson(res, 401, { error: { message: '尚未登录 Claude 官方账号（OAuth）：请先在 API 设置顶部的面板完成登录', type: 'authentication_error', code: 'not_logged_in' } });
            }
            throw error;
        }
        let versionRetried = false;
        let refreshed = false;
        while (true) {
            const { headers, payload } = buildAttempt(credentials, req.headers, anthropicBody);
            const upstream = await rawRequest(MESSAGES_URL, { method: 'POST', headers, body: payload, timeoutMs: 0 });
            const contentType = upstream.headers['content-type'] || '';
            if (wantStream && upstream.statusCode === 200 && contentType.includes('text/event-stream')) {
                res.writeHead(200, {
                    'content-type': 'text/event-stream; charset=utf-8',
                    'cache-control': 'no-cache',
                    connection: 'keep-alive',
                    'x-accel-buffering': 'no',
                });
                const { stream } = decompressStream(upstream);
                return await pipeline(stream, new AnthropicSseToOpenAi({ includeUsage }), res);
            }
            const { stream } = decompressStream(upstream);
            const buffer = await collectStream(stream);
            const text = buffer.toString('utf8');
            const parsed = parseJsonSafe(text);
            const status = upstream.statusCode;
            if (status === 400 && !versionRetried && adoptUpstreamVersion(text)) { versionRetried = true; continue; }
            const rejected = status === 401 || (status === 403 && isRevokedBearer(parsed ?? text));
            if (rejected && !refreshed) {
                try {
                    credentials = await resolveCredentials({ force: true });
                } catch (error) {
                    if (error.loginRequired) return sendJson(res, 401, { error: { message: '登录已失效，请在面板里重新登录', type: 'authentication_error', code: 'login_expired' } });
                    throw error;
                }
                refreshed = true;
                continue;
            }
            if (status === 200 && parsed && typeof parsed === 'object') {
                return sendJson(res, 200, anthropicToOpenAiResponse(parsed));
            }
            const message = parsed?.error?.message || parsed?.message || text.slice(0, 300) || '上游请求失败';
            return sendJson(res, status, { error: { message, type: parsed?.error?.type || 'upstream_error', code: status } });
        }
    }

    // ---------- Token 计数（OVO 的 token-stats 官方计数会把 messages 地址改写到这里） ----------
    // 整形口径与 messages 一致（同一 buildAttempt，只去掉 count_tokens 不收的字段），
    // 上游 JSON 原样返回；不耗额度。不做网络层盲重试，401/吊销时同 messages 刷新一次。

    async function handleCountTokens(req, res, rawBody) {
        let originalBody;
        try { originalBody = JSON.parse(rawBody.toString('utf8')); } catch { throw new HttpError(400, '请求体不是合法 JSON'); }
        if (!originalBody || typeof originalBody !== 'object') throw new HttpError(400, '请求体必须是 JSON 对象');
        let credentials;
        try {
            credentials = await resolveCredentials();
        } catch (error) {
            if (error.loginRequired) {
                return sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: '尚未登录 Claude 官方账号（OAuth）：请先在 API 设置顶部的面板完成登录' } });
            }
            throw error;
        }
        let refreshed = false;
        while (true) {
            const { headers, payload } = buildAttempt(credentials, req.headers, originalBody, { countTokens: true });
            const upstream = await rawRequest(COUNT_TOKENS_URL, { method: 'POST', headers, body: payload, timeoutMs: 120000 });
            const { stream } = decompressStream(upstream);
            const buffer = await collectStream(stream);
            const status = upstream.statusCode;
            const rejected = status === 401 || (status === 403 && isRevokedBearer(parseJsonSafe(buffer.toString('utf8')) ?? buffer.toString('utf8')));
            if (!rejected || refreshed) {
                res.writeHead(status, { ...forwardHeaders(upstream, { decoded: true }), 'content-length': buffer.length });
                return res.end(buffer);
            }
            try {
                credentials = await resolveCredentials({ force: true });
            } catch (error) {
                if (error.loginRequired) {
                    return sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: '登录已失效，请在面板里重新登录' } });
                }
                throw error;
            }
            refreshed = true;
        }
    }

    // ---------- 用量查询（对齐 Kelivo 的 usage()：同款端点与请求头，最多重试 3 次） ----------

    async function handleUsage(res) {
        let credentials;
        try {
            credentials = await resolveCredentials();
        } catch (error) {
            if (error.loginRequired) return sendJson(res, 401, { error: '尚未登录 Claude 官方账号，无法查看用量' });
            throw error;
        }
        const headers = {
            Authorization: `Bearer ${credentials.accessToken}`,
            Accept: 'application/json, text/plain, */*',
            'Accept-Encoding': 'gzip',
            'Content-Type': 'application/json',
            'User-Agent': `claude-cli/${versionState.current} (external, cli)`,
            'anthropic-beta': ACCOUNT_BETAS.join(','),
        };
        // Kelivo 口径：408 / 5xx（501 除外）可重试，429 永不重试；尊重 Retry-After。
        // 每次尝试内部再兜一层瞬时网络错误重试（wireRequestGetWithRetry）。
        let response = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            response = await wireRequestGetWithRetry(USAGE_URL, { headers });
            if (response.ok) break;
            const retryable = response.status === 408 || (response.status >= 500 && response.status !== 501);
            if (!retryable || attempt === 2) {
                throw new HttpError(502, `用量查询失败：${oauthErrorValue(response.data) || `HTTP ${response.status}`}`);
            }
            let delay = 500 * 2 ** attempt;
            const retryAfter = Number(response.headers['retry-after']);
            if (Number.isFinite(retryAfter) && retryAfter > 0) delay = Math.max(delay, retryAfter * 1000);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
        const usage = parseClaudeOAuthUsage(response.data);
        let plan = credentials.plan ?? null;
        if (!plan) {
            plan = await fetchPlan(credentials);
            if (plan) { credentials = { ...credentials, plan }; store.save(credentials); }
        }
        return sendJson(res, 200, { loggedIn: true, plan, fetchedAt: new Date().toISOString(), ...usage });
    }

    // ---------- HTTP 层 ----------

    function sendJson(res, status, data) {
        const text = JSON.stringify(data);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
        res.end(text);
    }

    function tokenMatches(req) {
        const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
        const candidate = bearer ?? req.headers['x-api-key'];
        if (!candidate) return false;
        const a = Buffer.from(String(candidate));
        const b = Buffer.from(panelToken);
        return a.length === b.length && timingSafeEqual(a, b);
    }

    function readBody(req, limit) {
        return new Promise((resolve, reject) => {
            const chunks = [];
            let size = 0;
            req.on('data', chunk => {
                size += chunk.length;
                if (size > limit) { reject(new HttpError(413, '请求体过大')); req.destroy(); return; }
                chunks.push(chunk);
            });
            req.on('end', () => resolve(Buffer.concat(chunks)));
            req.on('error', reject);
        });
    }

    const server = http.createServer(async (req, res) => {
        // 请求日志（一行：方法 + 路径 + 状态码；不记 body、不记任何 header 值）
        const logUrl = new URL(req.url, 'http://localhost');
        let logDone = false;
        res.on('close', () => {
            if (logDone) return;
            logDone = true;
            console.log(`[ovo-oauth] ${req.method} ${logUrl.pathname} -> ${res.statusCode}`);
        });
        try {
            const origin = req.headers.origin;
            if (origin && !allowedOrigins.includes(origin)) return sendJson(res, 403, { error: '未允许的网站来源' });
            if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
            if (req.method === 'OPTIONS') {
                res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-api-key, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access, X-Claude-Code-Session-Id');
                res.setHeader('Access-Control-Max-Age', '86400');
                res.writeHead(204);
                return res.end();
            }
            if (!tokenMatches(req)) return sendJson(res, 401, { error: 'Token 不对' });
            const url = logUrl;
            const route = `${req.method} ${url.pathname}`;
            if (route === 'POST /oauth/start') {
                return sendJson(res, 200, { url: buildAuthorizeUrl(), expiresInSeconds: PENDING_TTL_MS / 1000 });
            }
            if (route === 'POST /oauth/exchange') {
                const body = parseJsonSafe((await readBody(req, 65536)).toString('utf8')) ?? {};
                const credentials = await exchangeCode(body.code ?? body.input ?? '');
                return sendJson(res, 200, publicStatus(credentials));
            }
            if (route === 'GET /oauth/status') {
                let credentials = store.load();
                if (credentials && !credentials.requiresLogin && !credentials.plan) {
                    const plan = await fetchPlan(credentials);
                    if (plan) { credentials = { ...credentials, plan }; store.save(credentials); }
                }
                return sendJson(res, 200, publicStatus(credentials));
            }
            if (route === 'POST /oauth/logout') {
                pending = null;
                store.clear();
                return sendJson(res, 200, { ok: true });
            }
            if (route === 'GET /oauth/usage') {
                return await handleUsage(res);
            }
            if (route === 'GET /oauth/cache-settings') {
                return sendJson(res, 200, getCacheSettings());
            }
            if (route === 'POST /oauth/cache-settings') {
                const body = parseJsonSafe((await readBody(req, 65536)).toString('utf8')) ?? {};
                if (typeof body.promptCacheEnabled !== 'boolean' || !['5m', '1h'].includes(body.promptCacheTtl)) {
                    throw new HttpError(400, '设置不合法：promptCacheEnabled 要是布尔值，promptCacheTtl 要是 5m 或 1h');
                }
                return sendJson(res, 200, settingsStore.save(body));
            }
            if (route === 'POST /chat/completions' || route === 'POST /v1/chat/completions') {
                return await handleChatCompletions(req, res, await readBody(req, 32 * 1024 * 1024));
            }
            if (route === 'POST /messages/count_tokens' || route === 'POST /v1/messages/count_tokens') {
                return await handleCountTokens(req, res, await readBody(req, 32 * 1024 * 1024));
            }
            if (route === 'POST /messages' || route === 'POST /v1/messages') {
                return await handleMessages(req, res, await readBody(req, 32 * 1024 * 1024));
            }
            if (route === 'GET /models' || route === 'GET /v1/models') {
                return await handleModels(res);
            }
            return sendJson(res, 404, { error: '没有这个接口' });
        } catch (error) {
            if (res.headersSent) { res.destroy(); return; }
            if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
            console.error('[ovo-oauth]', error);
            return sendJson(res, 500, { error: `服务器内部错误：${error.message}` });
        }
    });
    return server;
}

export { CredentialStore, LoginRequiredError, HttpError };
