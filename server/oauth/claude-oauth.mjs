// Claude OAuth 复刻层：逐项对齐 Kelivo 的实现
// （lib/core/models/provider_oauth.dart、lib/core/services/auth/claude_oauth_adapter.dart、
//   lib/core/services/auth/claude_oauth_request.dart、oauth_pkce.dart）。
// 源码注释标注其移植自 OMP 的 Claude Code 指纹（anthropic.kdl / claude-code-fingerprint.ts）。
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { xxhash64Hex } from './xxhash64.mjs';

export const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
export const LOGIN_SCOPE = 'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload';
export const REFRESH_SCOPE = 'user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins';
export const AUTHORIZE_BASE = 'https://claude.ai/oauth/authorize';
export const EXCHANGE_URL = 'https://api.anthropic.com/v1/oauth/token';
export const REFRESH_URL = 'https://platform.claude.com/v1/oauth/token';
export const BOOTSTRAP_URL = 'https://api.anthropic.com/api/claude_cli/bootstrap?entrypoint=cli&model=claude-opus-4-8';
export const PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile';
export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export const MESSAGES_URL = 'https://api.anthropic.com/v1/messages?beta=true';
export const COUNT_TOKENS_URL = 'https://api.anthropic.com/v1/messages/count_tokens';
export const MODELS_URL = 'https://api.anthropic.com/v1/models';
export const REDIRECT_URI = 'http://localhost:54545/callback';

export const DEFAULT_CLAUDE_CODE_VERSION = '2.1.326';
export const SDK_VERSION = '0.128.0';
export const SYSTEM_INSTRUCTION = "You are Claude Code, Anthropic's official CLI for Claude.";
export const OAUTH_BETAS = [
    'claude-code-20250219',
    'oauth-2025-04-20',
    'interleaved-thinking-2025-05-14',
    'thinking-token-count-2026-05-13',
    'context-management-2025-06-27',
    'prompt-caching-scope-2026-01-05',
    'effort-2025-11-24',
    'fallback-credit-2026-06-01',
];
export const ACCOUNT_BETAS = [
    'claude-code-20250219',
    'oauth-2025-04-20',
    'interleaved-thinking-2025-05-14',
    'redact-thinking-2026-02-12',
    'context-management-2025-06-27',
    'prompt-caching-scope-2026-01-05',
    'advanced-tool-use-2025-11-20',
    'effort-2025-11-24',
    'extended-cache-ttl-2025-04-11',
];
// Kelivo 给 OAuth 建的服务商配置默认开提示缓存、TTL 1h
// （provider_oauth_service.dart 建 config 时 claudePromptCachingEnabled=true + ttl 1h）。
export const OAUTH_CACHE_CONTROL = { type: 'ephemeral', ttl: '1h' };

export const versionState = { current: DEFAULT_CLAUDE_CODE_VERSION };

function compareVersions(a, b) {
    const left = a.split('.').map(v => BigInt(v));
    const right = b.split('.').map(v => BigInt(v));
    for (let i = 0; i < 3; i++) {
        if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
    }
    return 0;
}

// 对齐 adoptRequiredClaudeCodeVersion：仅当服务端明确要求更高版本时才提升并允许重试。
export function adoptRequiredClaudeCodeVersion(errorBody, requestVersion) {
    try {
        const body = typeof errorBody === 'string' ? JSON.parse(errorBody) : errorBody;
        if (!body || typeof body !== 'object') return false;
        const error = body.error;
        if (!error || typeof error !== 'object') return false;
        const details = error.details;
        if (!details || typeof details !== 'object' || details.error_code !== 'claude_code_version_too_old') return false;
        const message = error.message;
        if (typeof message !== 'string') return false;
        const required = /\bversion (\d+\.\d+\.\d+) or newer is required\b/i.exec(message)?.[1];
        if (!required) return false;
        if (compareVersions(required, requestVersion ?? versionState.current) <= 0) return false;
        if (compareVersions(required, versionState.current) > 0) versionState.current = required;
        return true;
    } catch {
        return false;
    }
}

// oauth_pkce.dart：oauthRandomString(n) = n 字节安全随机数的 base64url（去填充）
export function oauthRandomString(bytes) {
    return randomBytes(bytes).toString('base64url');
}

export function pkceChallenge(verifier) {
    return createHash('sha256').update(Buffer.from(verifier, 'ascii')).digest('base64url');
}

export function newSessionId() {
    return randomUUID();
}

// claudeOAuthDeviceId：v2 用 NUL 分隔三段，v1 用冒号
export function claudeOAuthDeviceId(installId, accountId) {
    const text = accountId ? `omp-claude-device-id-v2\u0000${installId}\u0000${accountId}` : `omp-claude-device-id-v1:${installId}`;
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

const PASSTHROUGH_TOOLS = new Set(['web_search', 'code_execution', 'text_editor', 'computer']);
export const encodeToolName = name => (PASSTHROUGH_TOOLS.has(String(name).toLowerCase()) ? name : `_${name}`);
export const decodeToolName = name => (typeof name === 'string' && name.startsWith('_') ? name.slice(1) : name);

// 对齐 _claudeAuthorizationCode：接受整段回调 URL、query 串、裸 code、code#state
export function parseAuthorizationCode(input, expectedState) {
    let value = String(input ?? '').trim();
    if (!value) return null;
    let state;
    let url = null;
    try { url = new URL(value); } catch { url = null; }
    if (url && url.protocol) {
        state = url.searchParams.get('state') ?? undefined;
        value = url.searchParams.get('code') ?? '';
    } else if (value.includes('code=')) {
        const params = new URLSearchParams(value.replace(/^[?#]/, ''));
        state = params.get('state') ?? undefined;
        value = params.get('code') ?? '';
    }
    const fragment = value.indexOf('#');
    if (fragment >= 0) {
        state = value.substring(fragment + 1);
        value = value.substring(0, fragment);
    }
    if (!value || /\s/.test(value) || (state != null && state !== '' && state !== expectedState)) return null;
    return value;
}

export function claudeOAuthHeaders(credentials) {
    return {
        'Authorization': `Bearer ${credentials.accessToken}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-beta': OAUTH_BETAS.join(','),
        'anthropic-dangerous-direct-browser-access': 'true',
        'User-Agent': `claude-cli/${versionState.current} (external, cli)`,
        'x-app': 'cli',
        'X-Stainless-Arch': process.arch === 'arm64' ? 'arm64' : 'x64',
        'X-Stainless-Lang': 'js',
        'X-Stainless-OS': 'Linux',
        'X-Stainless-Package-Version': SDK_VERSION,
        'X-Stainless-Retry-Count': '0',
        'X-Stainless-Runtime': 'node',
        'X-Stainless-Runtime-Version': 'v26.12.1',
        'X-Stainless-Timeout': '600',
        'Accept-Encoding': 'gzip',
    };
}

function headerGet(headers, name) {
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) if (key.toLowerCase() === lower) return headers[key];
    return undefined;
}
function headerSet(headers, name, value) {
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) if (key.toLowerCase() === lower) delete headers[key];
    headers[name] = value;
}

// OMP 指纹取第一条 user 消息的第一个文本块
function firstUserText(messages) {
    for (const message of messages) {
        if (!message || typeof message !== 'object' || message.role !== 'user') continue;
        const content = message.content;
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) {
            for (const block of content) {
                if (block && typeof block === 'object' && block.type === 'text') return typeof block.text === 'string' ? block.text : '';
            }
        }
        return '';
    }
    return '';
}

function billingHeader(text) {
    const seed = [4, 7, 20].map(index => (index < text.length ? text[index] : '0')).join('');
    const fingerprint = createHash('sha256').update(`59cf53e54c78${seed}${versionState.current}`, 'utf8').digest('hex').substring(0, 3);
    return `x-anthropic-billing-header: cc_version=${versionState.current}.${fingerprint}; cc_entrypoint=cli; cch=00000;`;
}

// 复刻 Kelivo model_defaults_guesser 的 _claudeMaxOutput：OAuth 输出上限按模型定，
// 不是全模型一刀切（claude-opus-4-6 是 128000，与她 Kelivo 请求日志里的 max_tokens 一致）。
function normalizeGuesserId(modelId) {
    let id = String(modelId || '').toLowerCase();
    const at = id.lastIndexOf('@');
    if (at > 0) {
        const suffix = id.slice(at + 1);
        if (suffix && [...suffix].every(ch => ch >= '0' && ch <= '9')) id = id.slice(0, at);
    }
    return id;
}

const CLAUDE_VERSION_PATTERN = /claude-(?:(opus|sonnet|haiku)-(\d+)(?:[.-](\d{1,2})(?!\d))?|(\d+)(?:[.-](\d{1,2})(?!\d))?-(opus|sonnet|haiku))(?:$|[._:@/-])/;

function parseClaudeVersion(id) {
    const match = CLAUDE_VERSION_PATTERN.exec(id);
    if (!match) return null;
    const major = Number.parseInt(match[2] ?? match[4], 10);
    if (!Number.isFinite(major)) return null;
    return {
        family: match[1] ?? match[6],
        major,
        minor: Number.parseInt(match[3] ?? match[5] ?? '0', 10),
    };
}

export function claudeMaxOutput(modelId) {
    const id = normalizeGuesserId(modelId);
    const version = parseClaudeVersion(id);
    if ((version && version.major === 5) || /claude-(?:fable|mythos)-5(?:$|[._:@/-])/.test(id)) return 128000;
    if (version && version.major === 4) {
        if (version.family === 'opus' && version.minor <= 1) return 32000;
        if ((version.family === 'opus' || version.family === 'sonnet') && version.minor >= 6) return 128000;
    }
    if (/claude-3-haiku(?:$|[._:/])/.test(id)) return 8000;
    if (id.includes('claude-3-5-sonnet') || id.includes('claude-3.5-sonnet')) return 8192;
    return 64000;
}

// applyClaudeOAuthOutputLimits：上限取该模型的 maxOutput（claudeMaxOutput），
// 以下钳制与 thinking 预算调整与 Kelivo 原函数逐项一致。
export function applyOutputLimits(body) {
    const ceiling = claudeMaxOutput(body && body.model);
    const requested = body.max_tokens;
    body.max_tokens = typeof requested === 'number' && Number.isFinite(requested)
        ? Math.min(Math.max(Math.trunc(requested), 1), ceiling)
        : ceiling;
    const thinking = body.thinking;
    if (thinking && typeof thinking === 'object' && thinking.type === 'enabled'
        && typeof thinking.budget_tokens === 'number' && thinking.budget_tokens > 0) {
        const minBudget = 1024;
        const reserve = Math.min(Math.max(ceiling - minBudget, 1), 4000);
        const budget = Math.min(Math.max(Math.trunc(thinking.budget_tokens), minBudget), ceiling - reserve);
        body.max_tokens = Math.min(Math.max(budget + reserve, body.max_tokens), ceiling);
        thinking.budget_tokens = budget;
    }
}

// 复刻 Kelivo 的 applyAnthropicMessagesProtocolConstraints（Claude 请求构建最后一步）：
// 带 thinking（enabled / adaptive）的请求里，上游不接受 temperature / top_k，
// top_p 只接受 [0.95, 1.0]——Kelivo 的做法是直接删掉这些字段，而不是改写用户设定的值
//（用户在 Kelivo 里设的温度保留在设置里，只是不出现在带思考的请求中）。
// thinking 缺失或 type 为其他值时整条跳过，什么都不动。
export function applyAnthropicMessagesProtocolConstraints(body) {
    const thinking = body.thinking;
    if (!thinking || typeof thinking !== 'object'
        || (thinking.type !== 'enabled' && thinking.type !== 'adaptive')) return;
    delete body.temperature;
    delete body.top_k;
    if (typeof body.top_p === 'number' && (body.top_p < 0.95 || body.top_p > 1.0)) {
        delete body.top_p;
    }
    if (thinking.type === 'enabled'
        && typeof thinking.budget_tokens === 'number'
        && typeof body.max_tokens === 'number'
        && thinking.budget_tokens >= body.max_tokens) {
        thinking.budget_tokens = Math.max(body.max_tokens - 1024, 1024);
    }
}

function cacheClaudeRequest(system, tools, messages, cache) {
    if (tools.length && !tools.some(tool => tool.cache_control != null)) {
        for (let i = tools.length - 1; i >= 0; i--) {
            if (tools[i].defer_loading !== true) {
                tools[i].cache_control = { ...cache };
                break;
            }
        }
    }
    let count = system.filter(block => block.cache_control != null).length
        + tools.filter(tool => tool.cache_control != null).length;
    for (const message of messages) {
        if (!message || typeof message !== 'object' || !Array.isArray(message.content)) continue;
        count += message.content.filter(block => block && typeof block === 'object' && block.cache_control != null).length;
    }
    let budget = 4 - count;
    if (budget <= 0) return;
    const userIndices = [];
    messages.forEach((message, index) => {
        if (!message || typeof message !== 'object' || message.role !== 'user' || message.clear_at === 'next_user_message') return;
        const content = message.content;
        if (typeof content === 'string'
            || (Array.isArray(content) && content.some(block => block && typeof block === 'object' && block.type !== 'tool_result'))) {
            userIndices.push(index);
        }
    });
    const trailing = [];
    for (let index = messages.length - 1; index >= 0 && trailing.length < 2; index--) {
        const message = messages[index];
        if (message && typeof message === 'object' && message.clear_at !== 'next_user_message') trailing.push(index);
    }
    const candidates = new Set();
    if (trailing.length) candidates.add(trailing[0]);
    for (let ordinal = userIndices.length - 1; ordinal >= 0; ordinal--) {
        if ((ordinal + 1) % 15 === 0) candidates.add(userIndices[ordinal]);
    }
    for (const index of trailing) candidates.add(index);
    for (const index of candidates) {
        if (budget <= 0) break;
        const message = messages[index];
        if (!message || typeof message !== 'object') continue;
        const content = message.content;
        if (typeof content === 'string' && content.length) {
            message.content = [{ type: 'text', text: content, cache_control: { ...cache } }];
            budget--;
        } else if (Array.isArray(content)) {
            for (let i = content.length - 1; i >= 0; i--) {
                const block = content[i];
                if (!block || typeof block !== 'object') continue;
                if (['thinking', 'redacted_thinking', 'fallback', 'tool_addition', 'tool_removal'].includes(block.type)
                    || (block.type === 'text' && !(typeof block.text === 'string' ? block.text : ''))) continue;
                if (block.cache_control == null) {
                    block.cache_control = { ...cache };
                    budget--;
                }
                break;
            }
        }
    }
}

// encodeClaudeOAuthRequest 的忠实移植：入参 body 会被原地改写（调用方传克隆），
// headers 是普通对象（键大小写不敏感处理），返回最终要发送的 JSON 字符串。
// cacheControl：默认 OAUTH_CACHE_CONTROL（开、1h）；{ type: 'ephemeral' } 为 5 分钟档；
// 传 null 表示关闭提示缓存——不打任何 cache_control 断点，也不加 extended-cache-ttl beta。
export function encodeClaudeOAuthRequest(body, credentials, headers, fallbackSessionId, cacheControl = OAUTH_CACHE_CONTROL, options = {}) {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const cache = cacheControl ? { ...cacheControl } : null;
    const originalSystem = body.system;
    const system = [
        { type: 'text', text: billingHeader(firstUserText(messages)) },
        cache
            ? { type: 'text', text: SYSTEM_INSTRUCTION, cache_control: { ...cache } }
            : { type: 'text', text: SYSTEM_INSTRUCTION },
    ];
    if (typeof originalSystem === 'string' && originalSystem.trim().length) {
        system.push({ type: 'text', text: originalSystem });
    }
    if (Array.isArray(originalSystem)) {
        for (const block of originalSystem) {
            if (block && typeof block === 'object') system.push(block);
        }
    }
    body.system = system;
    delete body.cache_control;
    if (!('tools' in body)) body.tools = [];
    const tools = (Array.isArray(body.tools) ? body.tools : []).filter(tool => tool && typeof tool === 'object');
    for (const tool of tools) {
        if (tool.input_schema && typeof tool.input_schema === 'object' && typeof tool.name === 'string') {
            tool.name = encodeToolName(tool.name);
        }
    }
    for (const message of messages) {
        if (!message || typeof message !== 'object' || !Array.isArray(message.content)) continue;
        for (const block of message.content) {
            if (block && typeof block === 'object' && block.type === 'tool_use' && typeof block.name === 'string') {
                block.name = encodeToolName(block.name);
            }
        }
    }
    const choice = body.tool_choice;
    if (choice && typeof choice === 'object' && choice.type === 'tool' && typeof choice.name === 'string') {
        choice.name = encodeToolName(choice.name);
    }
    const metadata = body.metadata && typeof body.metadata === 'object' ? { ...body.metadata } : {};
    let sessionId = headerGet(headers, 'X-Claude-Code-Session-Id') ?? fallbackSessionId;
    const userId = metadata.user_id;
    let validUserId = false;
    if (typeof userId === 'string') {
        try {
            const decoded = JSON.parse(userId);
            if (decoded && typeof decoded === 'object' && typeof decoded.session_id === 'string' && decoded.session_id.length) {
                validUserId = true;
                sessionId = decoded.session_id;
            }
        } catch { /* 继续试旧格式 */ }
        const match = /^user_[0-9a-fA-F]{64}_account_[0-9a-f-]{36}_session_([0-9a-f-]{36})$/.exec(userId);
        if (match) {
            validUserId = true;
            sessionId = match[1];
        }
    }
    if (!validUserId) {
        const value = {
            device_id: credentials.deviceId ?? claudeOAuthDeviceId(credentials.installId ?? credentials.sessionId, credentials.accountId),
            session_id: sessionId,
        };
        if (credentials.accountId != null) value.account_uuid = credentials.accountId;
        metadata.user_id = JSON.stringify(value);
    }
    // count_tokens 官方不收 metadata（Extra inputs are not permitted）：调用方要求时不写这个字段
    if (!options.omitMetadata) body.metadata = metadata;
    else delete body.metadata;
    headerSet(headers, 'X-Claude-Code-Session-Id', sessionId);
    const betas = new Set([
        ...OAUTH_BETAS,
        ...(headerGet(headers, 'anthropic-beta')?.split(',').map(v => v.trim()).filter(Boolean) ?? []),
    ]);
    if (cache && cache.ttl === '1h') betas.add('extended-cache-ttl-2025-04-11');
    betas.delete('context-1m-2025-08-07');
    headerSet(headers, 'anthropic-beta', [...betas].join(','));
    if (cache) cacheClaudeRequest(system, tools, messages, cache);
    const order = ['model', 'system', 'messages', 'tools', 'metadata', 'max_tokens', 'thinking', 'context_management', 'output_config', 'stream'];
    const ordered = {};
    for (const key of order) if (key in body) ordered[key] = body[key];
    for (const [key, value] of Object.entries(body)) if (!order.includes(key)) ordered[key] = value;
    const encoded = JSON.stringify(ordered);
    const digest = xxhash64Hex(encoded, 0x4d659218e32a3268n);
    const cch = digest.substring(digest.length - 5);
    const marker = encoded.indexOf('"system":[{"type":"text","text":"x-anthropic-billing-header:');
    const index = encoded.indexOf('cch=00000', marker);
    if (index < 0) throw new Error('cch 占位符未找到');
    return encoded.slice(0, index + 4) + cch + encoded.slice(index + 9);
}

// 响应侧工具名解码（非流式 JSON）
export function decodeResponseToolNames(payload) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.content)) return payload;
    for (const block of payload.content) {
        if (block && typeof block === 'object' && block.type === 'tool_use' && typeof block.name === 'string') {
            block.name = decodeToolName(block.name);
        }
    }
    return payload;
}

export function isRevokedBearer(errorBody) {
    let message = null;
    if (errorBody && typeof errorBody === 'object') {
        const err = errorBody.error;
        message = (err && typeof err === 'object' ? err.message : null) ?? errorBody.message ?? (typeof err === 'string' ? err : null);
    } else if (typeof errorBody === 'string') {
        message = errorBody;
    }
    return message != null && /\bOAuth token has been revoked\b/i.test(String(message));
}

// Kelivo credentials() 的合并规则
export function credentialsFromTokenResponse(data, stored) {
    const str = v => (typeof v === 'string' && v.trim().length ? v : null);
    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null));
    const access = str(data?.access_token);
    const refresh = str(data?.refresh_token) ?? stored?.refreshToken ?? null;
    const expires = num(data?.expires_in);
    if (!access || !refresh || expires == null || expires <= 0) {
        const error = new Error('令牌响应不完整');
        error.code = 'invalid_response';
        throw error;
    }
    const account = data.account && typeof data.account === 'object' ? data.account : {};
    const organization = data.organization && typeof data.organization === 'object' ? data.organization : {};
    const accountId = str(account.uuid) ?? stored?.accountId ?? null;
    const installId = stored?.installId ?? oauthRandomString(32);
    return {
        accessToken: access,
        refreshToken: refresh,
        expiresAt: new Date(Date.now() + Math.trunc(expires) * 1000).toISOString(),
        sessionId: stored?.sessionId ?? newSessionId(),
        accountId,
        email: str(account.email_address) ?? stored?.email ?? null,
        organizationId: !stored ? (str(organization.uuid) ?? null) : (stored.organizationId ?? null),
        organizationName: !stored ? (str(organization.name) ?? null) : (stored.organizationName ?? null),
        deviceId: stored?.deviceId ?? claudeOAuthDeviceId(installId, accountId),
        installId,
        plan: stored?.plan ?? null,
        requiresLogin: false,
    };
}

// ---------- 用量解析（对齐 Kelivo 的 parseClaudeOAuthUsage） ----------
// 口径：旧式顶层窗口（five_hour / seven_day，百分比字段名 utilization）优先；
// 旧窗口缺失时回退到 limits 数组的现代条目（kind: session / weekly_all，字段名 percent）。
// seven_day_opus / seven_day_sonnet、limits 里的 weekly_scoped 分模型周窗口、
// 以及 extra usage（美元额度）也照 Kelivo 一并带出。
function oauthMapValue(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function oauthNumberValue(value) {
    let result = NaN;
    if (typeof value === 'number') result = value;
    else if (typeof value === 'string' && value.trim() !== '') result = Number(value);
    return Number.isFinite(result) ? result : null;
}
function oauthTimeValue(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function parseClaudeOAuthUsage(data) {
    const root = oauthMapValue(data);
    const limits = Array.isArray(root.limits) ? root.limits.filter(item => item && typeof item === 'object') : [];
    const windows = [];
    const ids = new Set();
    const clampPercent = value => Math.min(100, Math.max(0, value));
    function add(id, raw, { label = null, modern = false } = {}) {
        const bucket = oauthMapValue(raw);
        const percent = oauthNumberValue(bucket[modern ? 'percent' : 'utilization']);
        if (percent == null || ids.has(id)) return null;
        ids.add(id);
        const entry = { id, label, utilization: clampPercent(percent), resetsAt: oauthTimeValue(bucket.resets_at) };
        windows.push(entry);
        return entry;
    }
    function shared(id, key, kind) {
        const legacy = oauthMapValue(root[key]);
        if (oauthNumberValue(legacy.utilization) != null || oauthTimeValue(legacy.resets_at) != null) {
            return add(id, legacy);
        }
        for (const limit of limits) {
            if (limit.kind === kind) return add(id, limit, { modern: true });
        }
        return null;
    }
    const fiveHour = shared('fiveHour', 'five_hour', 'session');
    const sevenDay = shared('sevenDay', 'seven_day', 'weekly_all');
    add('weekly-opus', root.seven_day_opus, { label: 'Opus' });
    add('weekly-sonnet', root.seven_day_sonnet, { label: 'Sonnet' });
    for (const entry of limits) {
        const rawLabel = oauthMapValue(oauthMapValue(entry.scope).model).display_name;
        const label = typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim() : null;
        if (entry.kind !== 'weekly_scoped' || !label) continue;
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        if (slug) add(`weekly-${slug}`, entry, { label, modern: true });
    }
    // extra usage（美元额度）：spend 新形状优先，否则 extra_usage 旧形状
    function dollars(amountRaw, exponentRaw, currency, requireCurrency = false) {
        const amount = typeof amountRaw === 'number' ? amountRaw : null;
        const exponent = typeof exponentRaw === 'number' ? exponentRaw : null;
        if (amount == null || !Number.isFinite(amount) || amount < 0 || amount > 9007199254740991 || amount !== Math.trunc(amount)
            || exponent == null || !Number.isFinite(exponent) || exponent < 0 || exponent > 308 || exponent !== Math.trunc(exponent)
            || (currency == null ? requireCurrency : (typeof currency !== 'string' || currency.toUpperCase() !== 'USD'))) return null;
        return amount / 10 ** exponent;
    }
    const spend = root.spend ?? null;
    const extra = oauthMapValue(spend ?? root.extra_usage);
    let used = null;
    let limit = null;
    let valid = false;
    if (spend != null) {
        if (extra.enabled === true && 'limit' in extra) {
            const usedMoney = oauthMapValue(extra.used);
            const cap = oauthMapValue(extra.limit);
            used = dollars(usedMoney.amount_minor, usedMoney.exponent, usedMoney.currency, true);
            limit = dollars(cap.amount_minor, cap.exponent, cap.currency, true);
            valid = used != null && (extra.limit == null || (limit != null && limit > 0));
        }
    } else if (extra.is_enabled === true && 'monthly_limit' in extra) {
        const exponent = 'decimal_places' in extra ? extra.decimal_places : 2;
        const requireCurrency = 'currency' in extra;
        used = dollars(extra.used_credits, exponent, extra.currency, requireCurrency);
        limit = dollars(extra.monthly_limit, exponent, extra.currency, requireCurrency);
        valid = used != null && (extra.monthly_limit == null || (limit != null && limit > 0));
    }
    if (valid && (limit == null || Number.isFinite(used / limit)) && !ids.has('extra')) {
        ids.add('extra');
        windows.push({
            id: 'extra', label: '额外用量', unit: 'usd', used, limit,
            utilization: limit == null ? null : clampPercent(used / limit * 100), resetsAt: null,
        });
    }
    return { fiveHour, sevenDay, windows };
}

export function oauthErrorValue(data) {
    const error = data?.error;
    if (typeof error === 'string' && error.trim()) return error;
    if (error && typeof error === 'object' && typeof error.type === 'string') return error.type;
    return null;
}
