// OVO 离线主动消息服务：OVO 关着的时候，按沉默时长用 API key 生成一条消息，存进收件箱并推送通知。
// 网页打开时把收件箱里的消息拉回聊天记录。只保存最新一份聊天快照。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

export class JsonStateStore {
    constructor(filename) {
        this.filename = path.resolve(filename);
        try { this.state = JSON.parse(fs.readFileSync(this.filename, 'utf8')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; this.state = {}; }
        this.state.inbox ||= [];
    }
    get() { return this.state; }
    update(change) {
        const next = structuredClone(this.state);
        change(next);
        fs.mkdirSync(path.dirname(this.filename), { recursive: true });
        const temporary = this.filename + '.tmp';
        fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
        fs.renameSync(temporary, this.filename);
        this.state = next;
        return next;
    }
}

// ---------- 时间 ----------

function zonedParts(time, timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(time)).reduce((all, part) => ({ ...all, [part.type]: part.value }), {});
    return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function minutesOf(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function inQuietHours(time, settings) {
    const start = minutesOf(settings.quietStart), end = minutesOf(settings.quietEnd);
    if (start == null || end == null || start === end) return false;
    const now = zonedParts(time, settings.timezone).minutes;
    return start < end ? now >= start && now < end : now >= start || now < end;
}

function describeGap(ms) {
    const minutes = Math.round(ms / 60000);
    if (minutes < 60) return `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

function describeNow(time, timeZone) {
    return new Intl.DateTimeFormat('zh-CN', { timeZone, year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(time));
}

// ---------- 校验 ----------

// 主动消息的提示词，{间隔} 会换成距离上次互动多久。OVO 设置里可以改。
export const DEFAULT_WAKE_PROMPT = '[系统通知：距离上次互动已有 {间隔}，珂珂现在没有打开聊天。你可以选择要不要主动发消息，可以说你此刻想说的，可以开启新话题，也可以延续之前的对话说想说的话]';
// 模型没法「不输出」，所以给它一个不发的写法；这句不管提示词怎么改都会带上
const SKIP_RULE = '（这次发不发由你决定。不想发——生气了、想冷着，或者就是不想——就只输出 [不发]，别的什么都不写；想发就直接写要发的话。）';
export function isSkip(text) {
    return /^\s*[\[【]?\s*不发\s*[\]】]?\s*[。.!！]?\s*$/.test(String(text || ''));
}

function cleanSettings(value = {}) {
    const number = (v, min, max, fallback) => Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Math.round(Number(v)))) : fallback;
    let timezone = 'Asia/Taipei';
    try { if (value.timezone) { new Intl.DateTimeFormat('en', { timeZone: value.timezone }); timezone = value.timezone; } } catch (_) {}
    return {
        enabled: value.enabled === true,
        silenceMinutes: number(value.silenceMinutes, 15, 2880, 120),
        dailyCap: number(value.dailyCap, 0, 24, 3),
        quietStart: minutesOf(value.quietStart) == null ? '' : value.quietStart,
        quietEnd: minutesOf(value.quietEnd) == null ? '' : value.quietEnd,
        prompt: typeof value.prompt === 'string' ? value.prompt.trim().slice(0, 4000) : '',
        timezone
    };
}

function cleanSnapshot(value) {
    if (!value || typeof value !== 'object') throw new HttpError(400, '快照格式无效');
    if (typeof value.chatId !== 'string' || !value.chatId || value.chatId.length > 200) throw new HttpError(400, '缺少聊天 ID');
    if (typeof value.systemPrompt !== 'string') throw new HttpError(400, '缺少系统提示词');
    if (!Array.isArray(value.messages) || value.messages.length > 2000) throw new HttpError(400, '聊天记录格式无效');
    const messages = value.messages.map(m => {
        if (!m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string') throw new HttpError(400, '聊天记录只能是文字');
        return { role: m.role, content: m.content };
    });
    return {
        chatId: value.chatId,
        charName: String(value.charName || '').slice(0, 100),
        systemPrompt: value.systemPrompt,
        messages,
        lastMessageAt: Number(value.lastMessageAt) || Date.now()
    };
}

// ---------- 生成 ----------

function mergeRoles(messages) {
    const merged = [];
    for (const message of messages) {
        const previous = merged[merged.length - 1];
        if (previous && previous.role === message.role) previous.content += `\n\n${message.content}`;
        else merged.push({ ...message });
    }
    return merged;
}

export function buildPrompt(state, now, { manual = false } = {}) {
    const { snapshot, settings } = state;
    const pending = (state.inbox || []).filter(item => item.chatId === snapshot.chatId).map(item => ({ role: 'assistant', content: item.text }));
    const since = Math.max(snapshot.lastMessageAt || 0, state.lastSeenAt || 0, state.lastProactiveAt || 0);
    const template = settings.prompt || DEFAULT_WAKE_PROMPT;
    const lines = [template.split('{间隔}').join(describeGap(now - since))];
    // 手动点「现在发一条试试」时她正开着聊天，别让提示语说反了
    if (manual) lines.push('（更正：这次是对方在 OVO 里手动点了「现在发一条试试」，她此刻正开着聊天，上面说没打开不准确。）');
    if (pending.length) lines.push('（你之前主动发的消息对方还没看到，不要重复。）');
    if (state.lastSkipAt && state.lastSkipAt > since) lines.push(`（${describeGap(now - state.lastSkipAt)}前也问过你一次，那次你选了不发。）`);
    lines.push(SKIP_RULE);
    const instruction = `${lines.join('\n')}\n\n现在时间：${describeNow(now, settings.timezone)}（以这个时间为准）`;
    return { system: snapshot.systemPrompt, messages: mergeRoles([...snapshot.messages, ...pending, { role: 'user', content: instruction }]) };
}

// 正文里混着的 <thinking>/<think> 拆出来，不丢
export function splitThinking(text) {
    const parts = [];
    let rest = String(text || '').replace(/<(thinking|think)>([\s\S]*?)<\/\1>/gi, (_, __, inner) => { parts.push(inner.trim()); return ''; });
    const orphan = rest.match(/^([\s\S]*?)<\/(thinking|think)>/i);
    if (orphan) { parts.unshift(orphan[1].trim()); rest = rest.slice(orphan[0].length); }
    return { text: rest.trim(), thinking: parts.filter(Boolean).join('\n\n') };
}

function reasoningText(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(reasoningText).join('');
    if (value && typeof value === 'object') return reasoningText(value.text) || reasoningText(value.content) || reasoningText(value.thinking);
    return '';
}

export async function generate(api, prompt, fetchImpl = fetch) {
    if (!api.url || !api.key || !api.model) throw new Error('还没配置 API_URL / API_KEY / MODEL');
    const base = api.url.replace(/\/+$/, '').replace(/\/v1$/, '');
    let response, text, reasoning = '';
    if (api.format === 'anthropic') {
        const messages = prompt.messages[0]?.role === 'assistant' ? [{ role: 'user', content: '[开始]' }, ...prompt.messages] : prompt.messages;
        response = await fetchImpl(`${base}/v1/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': api.key, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify({ model: api.model, max_tokens: api.maxTokens || 1024, system: prompt.system, messages }),
            signal: AbortSignal.timeout(180000)
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(`接口返回 ${response.status}：${JSON.stringify(data?.error || data || '').slice(0, 300)}`);
        text = (data?.content || []).filter(block => block.type === 'text').map(block => block.text).join('');
        reasoning = (data?.content || []).filter(block => block.type === 'thinking').map(block => block.thinking || '').join('\n\n');
    } else {
        response = await fetchImpl(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api.key}` },
            body: JSON.stringify({ model: api.model, max_tokens: api.maxTokens || 1024, stream: false, messages: [{ role: 'system', content: prompt.system }, ...prompt.messages] }),
            signal: AbortSignal.timeout(180000)
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(`接口返回 ${response.status}：${JSON.stringify(data?.error || data || '').slice(0, 300)}`);
        const message = data?.choices?.[0]?.message || {};
        const content = message.content;
        text = Array.isArray(content) ? content.map(part => part.text || '').join('') : String(content || '');
        reasoning = reasoningText(message.reasoning_content) || reasoningText(message.reasoning) || reasoningText(message.reasoning_text) || reasoningText(message.reasoning_details);
    }
    const split = splitThinking(text);
    const thinking = [String(reasoning || '').trim(), split.thinking].filter(Boolean).join('\n\n');
    if (!split.text && !thinking) throw new Error('接口没有返回内容');
    return { text: split.text, thinking };
}

// ---------- 推送 ----------

export function previewOf(text) {
    const said = [...String(text).matchAll(/\[[^\[\]]*?的消息[：:]([\s\S]+?)\]/g)].map(match => match[1].trim());
    let preview = said.length ? said.join(' ') : String(text)
        .replace(/\[[^\[\]]*?的(表情包|语音|照片\/视频)[：:][^\]]*\]/g, (_, kind) => `[${kind}]`)
        .replace(/\[[^\[\]]*?[：:]([^\]]*)\]/g, '$1')
        .replace(/<[^>]+>/g, '');
    preview = preview.replace(/\s+/g, ' ').trim();
    return preview.length > 120 ? preview.slice(0, 119) + '…' : preview || '发来一条消息';
}

export async function notify(push, title, body, fetchImpl = fetch) {
    const results = [];
    if (push.url && push.token) {
        try {
            const response = await fetchImpl(`${push.url.replace(/\/+$/, '')}/send`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${push.token}` },
                body: JSON.stringify({ title: title.slice(0, 100), body: body.slice(0, 500) }), signal: AbortSignal.timeout(15000)
            });
            results.push(`webpush:${response.status}`);
        } catch (error) { results.push(`webpush:${error.message}`); }
    }
    if (push.bark) {
        try {
            const response = await fetchImpl(push.bark.replace(/\/+$/, ''), {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title, body, group: 'OVO', ...(push.openUrl ? { url: push.openUrl } : {}) }), signal: AbortSignal.timeout(15000)
            });
            results.push(`bark:${response.status}`);
        } catch (error) { results.push(`bark:${error.message}`); }
    }
    return results;
}

// ---------- 唤醒判断 ----------

export function whyNot(state, now, { presenceGraceMinutes = 10 } = {}) {
    const settings = state.settings;
    if (!settings?.enabled) return '没开启';
    if (!state.snapshot) return '还没收到聊天快照';
    if (now - (state.lastSeenAt || 0) < presenceGraceMinutes * 60000) return 'OVO 刚刚还开着';
    if (state.retryAfter && now < state.retryAfter) return '上次生成失败，稍后再试';
    if (inQuietHours(now, settings)) return '免打扰时段';
    const day = zonedParts(now, settings.timezone).day;
    if ((state.count?.day === day ? state.count.n : 0) >= settings.dailyCap) return '今天已到上限';
    const since = Math.max(state.snapshot.lastMessageAt || 0, state.lastSeenAt || 0, state.lastProactiveAt || 0, state.lastSkipAt || 0);
    if (now - since < settings.silenceMinutes * 60000) return '沉默时间还不够';
    return '';
}

export async function runOnce(context, { force = false, now = Date.now(), fetchImpl = fetch } = {}) {
    const { store, api, push } = context;
    const state = store.get();
    const reason = force ? (state.snapshot ? '' : '还没收到聊天快照') : whyNot(state, now, context);
    if (reason) return { sent: false, reason };
    try {
        const { text, thinking } = await generate(api, buildPrompt(state, now, { manual: force }), fetchImpl);
        // 他选了不发：不进收件箱、不推送、不算今天的条数，沉默计时从现在重新算
        if (!text || isSkip(text)) {
            const at = Date.now();
            store.update(next => {
                next.lastSkipAt = at;
                next.retryAfter = 0;
                next.lastRun = { at, result: '他这次选择了不发', ...(thinking ? { thinking: thinking.slice(0, 4000) } : {}) };
            });
            return { sent: false, skipped: true, reason: '他这次选择了不发', thinking };
        }
        const item = { id: randomUUID(), chatId: state.snapshot.chatId, text, ...(thinking ? { thinking } : {}), createdAt: Date.now() };
        const day = zonedParts(item.createdAt, state.settings.timezone).day;
        store.update(next => {
            next.inbox = [...(next.inbox || []), item].slice(-50);
            next.lastProactiveAt = item.createdAt;
            next.count = { day, n: (next.count?.day === day ? next.count.n : 0) + 1 };
            next.retryAfter = 0;
            next.lastRun = { at: item.createdAt, result: '已生成' };
        });
        const pushed = await notify(push, state.snapshot.charName || 'OVO', previewOf(text), fetchImpl);
        store.update(next => { next.lastRun.push = pushed; });
        return { sent: true, item, pushed };
    } catch (error) {
        store.update(next => { next.retryAfter = Date.now() + 30 * 60000; next.lastRun = { at: Date.now(), result: `失败：${error.message}`.slice(0, 400) }; });
        return { sent: false, reason: error.message };
    }
}

export function startWakeLoop(context) {
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            const result = await runOnce(context);
            if (result.sent) console.log(new Date().toISOString(), '已生成主动消息', result.pushed);
        } catch (error) { console.error('唤醒检查出错', error); }
        finally { running = false; }
    };
    const timer = setInterval(tick, Math.max(1, context.checkMinutes || 5) * 60000);
    setTimeout(tick, 5000);
    return () => clearInterval(timer);
}

// ---------- HTTP ----------

function authorized(req, token) {
    const actual = Buffer.from(req.headers.authorization || '');
    const expected = Buffer.from('Bearer ' + token);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readBody(req, limit = 4 * 1024 * 1024) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new HttpError(415, '需要 JSON 请求体');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw new HttpError(413, '请求体过大');
        chunks.push(chunk);
    }
    try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        return value;
    } catch (_) { throw new HttpError(400, 'JSON 格式无效'); }
}

export function createProactiveServer(context) {
    const { clientToken, allowedOrigins, store } = context;
    if (typeof clientToken !== 'string' || clientToken.length < 32) throw new Error('CLIENT_TOKEN 至少 32 个字符');
    if (!Array.isArray(allowedOrigins) || !allowedOrigins.length) throw new Error('ALLOWED_ORIGINS 不能为空');

    const status = () => {
        const state = store.get(), now = Date.now();
        const day = state.settings ? zonedParts(now, state.settings.timezone).day : '';
        return {
            protocol: 'ovo-proactive-v1',
            settings: state.settings || null,
            chatName: state.snapshot?.charName || '',
            messageCount: state.snapshot?.messages.length || 0,
            lastMessageAt: state.snapshot?.lastMessageAt || 0,
            lastSeenAt: state.lastSeenAt || 0,
            todayCount: state.count?.day === day ? state.count.n : 0,
            inboxCount: (state.inbox || []).length,
            waiting: whyNot(state, now, context) || '条件满足，下次检查就会发',
            lastRun: state.lastRun || null,
            apiReady: !!(context.api?.url && context.api?.key && context.api?.model),
            push: [context.push?.url && context.push?.token ? 'webpush' : '', context.push?.bark ? 'bark' : ''].filter(Boolean)
        };
    };

    const server = http.createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Vary', 'Origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        const reply = (code, value) => { res.writeHead(code); res.end(JSON.stringify(value)); };
        try {
            const origin = req.headers.origin;
            if (origin && !allowedOrigins.includes(origin)) throw new HttpError(403, '未允许的网站来源');
            if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
            if (req.method === 'OPTIONS') {
                res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
                res.writeHead(204); res.end(); return;
            }
            if (!authorized(req, clientToken)) throw new HttpError(401, 'Token 无效');
            const route = new URL(req.url, 'http://localhost').pathname;
            if (req.method === 'GET' && route === '/status') return reply(200, status());
            if (req.method === 'GET' && route === '/inbox') return reply(200, { items: store.get().inbox || [] });
            if (req.method !== 'POST') throw new HttpError(404, '接口不存在');
            const body = await readBody(req);
            if (route === '/sync') {
                const snapshot = body.snapshot ? cleanSnapshot(body.snapshot) : null;
                const settings = body.settings ? cleanSettings(body.settings) : null;
                store.update(next => {
                    if (snapshot) next.snapshot = snapshot;
                    if (settings) next.settings = settings;
                    next.lastSeenAt = Date.now();
                });
                return reply(200, status());
            }
            if (route === '/heartbeat') {
                store.update(next => { next.lastSeenAt = Date.now(); });
                return reply(200, { ok: true });
            }
            if (route === '/ack') {
                const ids = new Set(Array.isArray(body.ids) ? body.ids.filter(id => typeof id === 'string') : []);
                store.update(next => {
                    const taken = (next.inbox || []).filter(item => ids.has(item.id));
                    next.inbox = (next.inbox || []).filter(item => !ids.has(item.id));
                    // 取走的消息并进快照，下次生成时接得上
                    if (next.snapshot) for (const item of taken) if (item.chatId === next.snapshot.chatId) {
                        next.snapshot.messages.push({ role: 'assistant', content: item.text });
                        next.snapshot.lastMessageAt = Math.max(next.snapshot.lastMessageAt || 0, item.createdAt);
                    }
                    next.lastSeenAt = Date.now();
                });
                return reply(200, { removed: ids.size });
            }
            if (route === '/trigger') {
                const result = await runOnce(context, { force: true });
                if (result.skipped) return reply(200, { sent: false, skipped: true, thinking: result.thinking || '' });
                return reply(result.sent ? 200 : 409, result.sent ? { sent: true, pushed: result.pushed } : { error: result.reason });
            }
            throw new HttpError(404, '接口不存在');
        } catch (error) {
            if (!res.headersSent) reply(error.status || 500, { error: error.status ? error.message : '服务内部错误' });
            else res.end();
        }
    });
    server.requestTimeout = 200000;
    server.headersTimeout = 10000;
    return server;
}
