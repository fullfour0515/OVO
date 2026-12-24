// OVO 离线主动消息服务：OVO 关着的时候，按沉默时长用 API key 生成一条消息，存进收件箱并推送通知。
// 网页打开时把收件箱里的消息拉回聊天记录。只保存最新一份聊天快照。
import { McpClient } from './mcp.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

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
// OVO 开着、只是她一阵子没说话时用的那份（面板上是第二个框）
export const DEFAULT_OPEN_WAKE_PROMPT = '[系统通知：距离上次互动已有 {间隔}，珂珂开着 OVO，但有一阵子没说话了。你可以选择要不要主动发消息，可以说你此刻想说的，可以开启新话题，也可以延续之前的对话说想说的话]';
// 模型没法「不输出」，所以给它一个不发的写法；这句不管提示词怎么改都会带上
const SKIP_RULE = '（这次发不发由你决定。不想发——生气了、想冷着，或者就是不想——就只输出 [不发]，别的什么都不写；想发就直接写要发的话。）';
export function isSkip(text) {
    return /^\s*[\[【]?\s*不发\s*[\]】]?\s*[。.!！]?\s*$/.test(String(text || ''));
}
// 他有时先写一句、调完工具再落一个 [不发]：只要有一行是 [不发]，或者整段以 [不发] 收尾，就算这次不发；
// 前面写的那几句当成「写了没发」留给她看，不推送。没有就返回 null。
export function skipOf(text) {
    const raw = String(text || '');
    if (!raw.trim() || isSkip(raw)) return { draft: '' };
    const lines = raw.split('\n');
    const tail = /[\[【]\s*不发\s*[\]】]\s*[。.!！]?\s*$/;
    if (!lines.some(line => isSkip(line) && line.trim()) && !tail.test(raw)) return null;
    const draft = lines.filter(line => !isSkip(line)).join('\n').replace(tail, '').replace(/\n{3,}/g, '\n\n').trim();
    return { draft };
}

function cleanSettings(value = {}, prev = {}) {
    const number = (v, min, max, fallback) => Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Math.round(Number(v)))) : fallback;
    const bool = (v, fallback) => typeof v === 'boolean' ? v : fallback;
    let timezone = 'Asia/Taipei';
    try { if (value.timezone) { new Intl.DateTimeFormat('en', { timeZone: value.timezone }); timezone = value.timezone; } } catch (_) {}
    return {
        enabled: value.enabled === true,
        silenceMinutes: number(value.silenceMinutes, 1, 2880, 120),
        // 开/关两档（2026-12-11 她定的：没开 OVO 时 30 分钟一次，开着时 1 小时一次；面板由 Duet 做两个设置栏）
        closedEnabled: bool(value.closedEnabled, bool(prev.closedEnabled, true)),
        closedMinutes: number(value.closedMinutes, 1, 2880, number(prev.closedMinutes, 1, 2880, 30)),
        openEnabled: bool(value.openEnabled, bool(prev.openEnabled, true)),
        openMinutes: number(value.openMinutes, 1, 2880, number(prev.openMinutes, 1, 2880, 60)),
        dailyCap: number(value.dailyCap, 0, 24, 3),
        quietStart: minutesOf(value.quietStart) == null ? '' : value.quietStart,
        quietEnd: minutesOf(value.quietEnd) == null ? '' : value.quietEnd,
        prompt: typeof value.prompt === 'string' ? value.prompt.trim().slice(0, 4000) : '',
        openPrompt: typeof value.openPrompt === 'string' ? value.openPrompt.trim().slice(0, 4000) : (typeof prev.openPrompt === 'string' ? prev.openPrompt : ''),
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
        notifyName: String(value.notifyName || '').slice(0, 100),
        systemPrompt: value.systemPrompt,
        messages,
        lastMessageAt: Number(value.lastMessageAt) || Date.now()
    };
}

// 她每发一条，OVO 就报一声（就算这轮生成没发出去、失败了，或者她只发不点回复）
function cleanTouch(value) {
    if (!value || typeof value !== 'object') return null;
    if (typeof value.chatId !== 'string' || !value.chatId || value.chatId.length > 200) return null;
    const items = (Array.isArray(value.items) ? value.items : []).slice(-50).map(item => ({
        at: Math.min(Date.now(), Number(item?.at) || 0),
        text: typeof item?.text === 'string' ? item.text.slice(0, 8000) : ''
    })).filter(item => item.at > 0);
    return items.length ? { chatId: value.chatId, items } : null;
}

// 她最后一条消息的时间：快照、原样请求、她发消息时的报到，取最新的
export function lastUserMessageAt(state, context = {}) {
    const snapshot = state.snapshot;
    if (!snapshot) return 0;
    const capture = context.capture?.get?.();
    const fromCapture = capture && capture.chatId === snapshot.chatId ? Number(capture.lastMessageAt) || 0 : 0;
    return Math.max(snapshot.lastMessageAt || 0, fromCapture);
}

// 原样请求之后她又说的话（那份请求里没有），生成时补在末尾
export function notesAfter(state, chatId, after) {
    return (state.userNotes || []).filter(n => n.chatId === chatId && n.at > (after || 0) && n.text).map(n => n.text);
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

export function buildPrompt(state, now, { manual = false, open = false, lastMessageAt } = {}) {
    const { snapshot, settings } = state;
    const pending = (state.inbox || []).filter(item => item.chatId === snapshot.chatId).map(item => ({ role: 'assistant', content: item.text }));
    const lastAt = lastMessageAt ?? (snapshot.lastMessageAt || 0);
    const since = open
        ? Math.max(lastAt, state.lastProactiveAt || 0)
        : Math.max(lastAt, state.lastSeenAt || 0, state.lastProactiveAt || 0);
    // 关着、开着各一份叫醒的话；手动点试试时她正开着，用开着那份
    const template = (open || manual) ? (settings.openPrompt || DEFAULT_OPEN_WAKE_PROMPT) : (settings.prompt || DEFAULT_WAKE_PROMPT);
    const lines = [template.split('{间隔}').join(describeGap(now - since))];
    // 手动点「现在发一条试试」时她正开着聊天，别让提示语说反了
    if (manual) lines.push('（这次是对方在 OVO 里手动点了「现在发一条试试」。）');
    if (pending.length) lines.push('（你之前主动发的消息对方还没看到，不要重复。）');
    if (state.lastSkipAt && state.lastSkipAt > since) lines.push(`（${describeGap(now - state.lastSkipAt)}前也问过你一次，那次你选了不发。）`);
    lines.push(SKIP_RULE);
    const instruction = `${lines.join('\n')}\n\n现在时间：${describeNow(now, settings.timezone)}（以这个时间为准）`;
    return { system: snapshot.systemPrompt, instruction, pending, messages: mergeRoles([...snapshot.messages, ...pending, { role: 'user', content: instruction }]) };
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

const NO_ANSWER = '珂珂没有回应';
const CHECK_HINT = '想确认她在干嘛，可以查岗；查不到就当她没回应。';

async function runTool(mcp, name, args, used) {
    used.push(name);
    try {
        const result = await mcp.call(name, args);
        if (name === 'await_new_screenshot' && !result.text && !result.images.length) return { text: NO_ANSWER, images: [] };
        return result;
    } catch (error) {
        // 等不到新截图不是错误：没有回应本身就是给他看的信息
        if (name === 'await_new_screenshot') return { text: NO_ANSWER, images: [] };
        return { text: `工具没调成：${error.message}`, images: [], isError: true };
    }
}

async function callApi(fetchImpl, url, headers, body) {
    const response = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`接口返回 ${response.status}：${JSON.stringify(data?.error || data || '').slice(0, 300)}`);
    return data;
}

// options.mcp：{ url, token, tools, timeoutMs, maxRounds }，填了就把查岗工具交给他
export async function generate(api, prompt, fetchImpl = fetch, options = {}) {
    if (!api.url || !api.key || !api.model) throw new Error('还没配置 API_URL / API_KEY / MODEL');
    const base = api.url.replace(/\/+$/, '').replace(/\/v1$/, '');
    const used = options.used || [];
    let mcp = null;
    if (options.mcp?.url) {
        mcp = options.mcpClient || new McpClient({ url: options.mcp.url, token: options.mcp.token, allow: options.mcp.tools || [], timeoutMs: options.mcp.timeoutMs, fetchImpl });
        try { await mcp.connect(); } catch (error) { console.warn('查岗工具连不上，这次不带工具：', error.message); mcp = null; }
    }
    const tools = mcp?.tools || [];
    // 工具真连上了才告诉他可以查岗
    if (tools.length) {
        const hint = options.mcp.hint || CHECK_HINT;
        const messages = [...prompt.messages];
        const tail = messages[messages.length - 1];
        if (tail?.role === 'user' && typeof tail.content === 'string') {
            const at = tail.content.lastIndexOf('\n\n现在时间：');
            const content = at >= 0 ? `${tail.content.slice(0, at)}\n${hint}${tail.content.slice(at)}` : `${tail.content}\n${hint}`;
            messages[messages.length - 1] = { ...tail, content };
        }
        prompt = { ...prompt, messages };
    }
    const maxRounds = Math.max(1, options.mcp?.maxRounds || 6);
    const texts = [], reasonings = [];
    let finalText = '';
    try {
        if (api.format === 'anthropic') {
            const messages = prompt.messages[0]?.role === 'assistant' ? [{ role: 'user', content: '[开始]' }, ...prompt.messages] : [...prompt.messages];
            const toolDefs = tools.map(tool => ({ name: tool.name, description: tool.description || '', input_schema: tool.inputSchema || { type: 'object', properties: {} } }));
            for (let round = 0; round < maxRounds; round++) {
                const last = round === maxRounds - 1;
                const data = await callApi(fetchImpl, `${base}/v1/messages`, { 'Content-Type': 'application/json', 'x-api-key': api.key, 'anthropic-version': '2023-06-01' },
                    { model: api.model, max_tokens: api.maxTokens || 1024, system: prompt.system, messages, ...(toolDefs.length ? { tools: toolDefs, ...(last ? { tool_choice: { type: 'none' } } : {}) } : {}) });
                const blocks = data?.content || [];
                finalText = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
                if (finalText.trim()) texts.push(finalText);
                const thought = blocks.filter(b => b.type === 'thinking').map(b => b.thinking || '').join('\n\n');
                if (thought) reasonings.push(thought);
                const calls = blocks.filter(b => b.type === 'tool_use');
                if (!calls.length || !mcp || last) break;
                messages.push({ role: 'assistant', content: blocks });
                const results = [];
                for (const call of calls) {
                    const r = await runTool(mcp, call.name, call.input, used);
                    results.push({ type: 'tool_result', tool_use_id: call.id, is_error: !!r.isError, content: [
                        ...(r.text || !r.images.length ? [{ type: 'text', text: r.text || '（空）' }] : []),
                        ...r.images.map(img => ({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data } }))
                    ] });
                }
                messages.push({ role: 'user', content: results });
            }
        } else {
            const messages = [{ role: 'system', content: prompt.system }, ...prompt.messages];
            const toolDefs = tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description || '', parameters: tool.inputSchema || { type: 'object', properties: {} } } }));
            for (let round = 0; round < maxRounds; round++) {
                const last = round === maxRounds - 1;
                const data = await callApi(fetchImpl, `${base}/v1/chat/completions`, { 'Content-Type': 'application/json', Authorization: `Bearer ${api.key}` },
                    { model: api.model, max_tokens: api.maxTokens || 1024, stream: false, messages, ...(toolDefs.length ? { tools: toolDefs, ...(last ? { tool_choice: 'none' } : {}) } : {}) });
                const message = data?.choices?.[0]?.message || {};
                const content = message.content;
                finalText = Array.isArray(content) ? content.map(part => part.text || '').join('') : String(content || '');
                if (finalText.trim()) texts.push(finalText);
                const thought = reasoningText(message.reasoning_content) || reasoningText(message.reasoning) || reasoningText(message.reasoning_text) || reasoningText(message.reasoning_details);
                if (thought) reasonings.push(thought);
                const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
                if (!calls.length || !mcp || last) break;
                messages.push({ role: 'assistant', content: finalText || null, tool_calls: calls, ...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}) });
                const images = [];
                for (const call of calls) {
                    let args = {};
                    try { args = JSON.parse(call.function?.arguments || '{}'); } catch (_) {}
                    const r = await runTool(mcp, call.function?.name, args, used);
                    messages.push({ role: 'tool', tool_call_id: call.id, content: r.text || (r.images.length ? '（截图在下一条）' : '（空）') });
                    images.push(...r.images);
                }
                // 很多中转的 tool 消息不收图片，截图单独放一条
                if (images.length) messages.push({ role: 'user', content: [{ type: 'text', text: '[查岗截图]' }, ...images.map(img => ({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.data}` } }))] });
            }
        }
    } finally {
        if (mcp && !options.mcpClient) await mcp.close();
    }
    // 他说的话以最后一轮为准；最后一轮只剩空白时，用前面说过的
    const split = splitThinking(finalText.trim() ? finalText : texts.join('\n'));
    const thinking = [...reasonings.map(r => String(r).trim()), split.thinking].filter(Boolean).join('\n\n');
    if (!split.text && !thinking) throw new Error('接口没有返回内容');
    return { text: split.text, thinking };
}

// ---------- 推送 ----------

// 推送用：一个气泡一条，最多 6 条，多出来的并进最后一条
// 一个气泡一条推送。带格式的按格式认（[X的消息：…]、语音、表情包…），没套格式的普通文字按空行分
// （OVO 私聊开了「普通消息不用套格式」时他就这么写，网页那边也是这么分气泡的）
function closingBracket(text, start) {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
        if (text[i] === '[') depth++;
        else if (text[i] === ']' && --depth === 0) return i;
    }
    return -1;
}

function isFormatBlock(block) {
    const inner = block.slice(1, -1);
    if (/^[^\[\]\n]{1,60}?[：:]/.test(inner)) return true;
    return /^[^\[\]\n]{0,40}(撤回了|发起了|通话|接收了|退回了|领取了|拒收了|拒绝了|更新状态|戳了戳|拍了拍|小剧场分享|已接收礼物|接收|退回|退还|同意了)/.test(inner);
}

function bubbleOfBlock(block) {
    let m = block.match(/^\[[^\[\]\n]*?的消息[：:]([\s\S]*)\]$/);
    if (m) return m[1];
    m = block.match(/^\[[^\[\]\n]*?引用[\s\S]*?并回复[：:]([\s\S]*)\]$/);
    if (m) return m[1];
    m = block.match(/^\[[^\[\]\n]*?的(表情包|语音|照片\/视频)[：:]/);
    if (m) return `[${m[1]}]`;
    m = block.match(/^\[[^\[\]\n]*?发来的照片\/视频[：:]/);
    if (m) return '[照片/视频]';
    return ''; // 状态、收礼、撤回之类不显示的不推
}

export function bubblesOf(text, max = 6) {
    const source = String(text);
    const said = [];
    let buffer = '';
    const flush = () => {
        buffer.replace(/<[^>]+>/g, '').split(/\n[ \t\u3000]*\n/).forEach(part => { if (part.trim()) said.push(part); });
        buffer = '';
    };
    for (let i = 0; i < source.length;) {
        if (source[i] === '[') {
            const end = closingBracket(source, i);
            if (end !== -1 && isFormatBlock(source.slice(i, end + 1))) {
                flush();
                const bubble = bubbleOfBlock(source.slice(i, end + 1));
                if (bubble.trim()) said.push(bubble);
                i = end + 1;
                continue;
            }
        }
        buffer += source[i++];
    }
    flush();
    const lines = said.map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!lines.length) return [previewOf(text)];
    const list = lines.length > max ? [...lines.slice(0, max - 1), lines.slice(max - 1).join(' ')] : lines;
    return list.map(line => line.length > 120 ? line.slice(0, 119) + '…' : line);
}

export function previewOf(text) {
    const said = [...String(text).matchAll(/\[[^\[\]]*?的消息[：:]([\s\S]+?)\]/g)].map(match => match[1].trim());
    let preview = said.length ? said.join(' ') : String(text)
        .replace(/\[[^\[\]]*?的(表情包|语音|照片\/视频)[：:][^\]]*\]/g, (_, kind) => `[${kind}]`)
        .replace(/\[[^\[\]]*?[：:]([^\]]*)\]/g, '$1')
        .replace(/<[^>]+>/g, '');
    preview = preview.replace(/\s+/g, ' ').trim();
    return preview.length > 120 ? preview.slice(0, 119) + '…' : preview || '发来一条消息';
}

export async function notify(push, title, body, fetchImpl = fetch, tag = '') {
    const results = [];
    if (push.url && push.token) {
        try {
            const response = await fetchImpl(`${push.url.replace(/\/+$/, '')}/send`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${push.token}` },
                body: JSON.stringify({ title: title.slice(0, 100), body: body.slice(0, 500), ...(tag ? { tag } : {}) }), signal: AbortSignal.timeout(15000)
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

// ---------- 官号通道（读缓存） ----------
// OVO 每轮把第一次发给官方 /v1/messages 的请求体原样同步过来（POST /sync-request）。
// 主动生成时前面一个字不动、末尾追加沉默提示，经 ovo-oauth 发出，命中她聊天那份缓存。
// 请求体有几 MB，单独存文件，不进 state.json（免得每次心跳都克隆一遍）。

export class CaptureStore {
    constructor(filename) {
        this.filename = path.resolve(filename);
        try { this.value = JSON.parse(fs.readFileSync(this.filename, 'utf8')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; this.value = null; }
    }
    get() { return this.value; }
    save(value) {
        fs.mkdirSync(path.dirname(this.filename), { recursive: true });
        const temporary = this.filename + '.tmp';
        fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
        fs.renameSync(temporary, this.filename);
        this.value = value;
    }
}

// 缓存一小时；capturedAt 超过 55 分钟就别指望命中，回退中转
export const CAPTURE_FRESH_MS = 55 * 60000;

export async function generateOfficial(official, capture, instruction, fetchImpl = fetch, notes = [], pending = []) {
    const body = structuredClone(capture.body);
    for (const key of Object.keys(body)) if (key.startsWith('__')) delete body[key];
    body.stream = false;
    // 存下这份请求之后她又发的话，跟叫醒的话放在同一条里，前面整段不动，缓存照样读
    const content = notes.length ? `${notes.join('\n')}\n\n${instruction}` : instruction;
    // 他之前主动发了、她还没看到的那几条，接在原样请求后面（跟中转通道一样当成他说过的话），
    // 不然他每次醒来都不知道自己已经说过什么。只往后接，前面整段不动，缓存照样读
    const earlier = (pending || []).map(m => String(m && m.content || '').trim()).filter(Boolean);
    const tail = earlier.length ? [{ role: 'assistant', content: earlier.join('\n\n') }] : [];
    body.messages = [...body.messages, ...tail, { role: 'user', content }];
    const data = await callApi(fetchImpl, official.url.replace(/\/+$/, '') + '/v1/messages',
        { 'Content-Type': 'application/json', Authorization: 'Bearer ' + official.token }, body);
    const blocks = data?.content || [];
    const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
    const thinking = blocks.filter(b => b.type === 'thinking').map(b => b.thinking || '').join('\n\n');
    return { text, thinking, usage: data?.usage || null };
}

// ---------- 唤醒判断 ----------

// OVO 开着时前端每 60 秒发一次心跳（proactive-sync.js）；2.5 分钟内有心跳/同步就算开着
export const OPEN_WINDOW_MS = 150000;
export function isOpen(state, now) {
    return now - (state.lastSeenAt || 0) < OPEN_WINDOW_MS;
}

export function whyNot(state, now, context = {}) {
    const settings = state.settings;
    if (!settings?.enabled) return '没开启';
    if (!state.snapshot) return '还没收到聊天快照';
    const open = isOpen(state, now);
    if (open && settings.openEnabled === false) return 'OVO 开着（开着时主动已关）';
    if (!open && settings.closedEnabled === false) return 'OVO 没开着（关着时主动已关）';
    if (state.retryAfter && now < state.retryAfter) return '上次生成失败，稍后再试';
    if (inQuietHours(now, settings)) return '免打扰时段';
    const day = zonedParts(now, settings.timezone).day;
    if ((state.count?.day === day ? state.count.n : 0) >= settings.dailyCap) return '今天已到上限';
    // 开着时 lastSeenAt 一直在刷新，不能算进沉默计时，否则永远攒不够
    const lastMessageAt = lastUserMessageAt(state, context);
    const since = open
        ? Math.max(lastMessageAt, state.lastProactiveAt || 0, state.lastSkipAt || 0)
        : Math.max(lastMessageAt, state.lastSeenAt || 0, state.lastProactiveAt || 0, state.lastSkipAt || 0);
    const needMinutes = open ? (settings.openMinutes ?? 60) : (settings.closedMinutes ?? 30);
    if (now - since < needMinutes * 60000) return open ? 'OVO 开着，沉默时间还不够' : '沉默时间还不够';
    return '';
}

export async function runOnce(context, { force = false, now = Date.now(), fetchImpl = fetch } = {}) {
    const { store, api, push } = context;
    const state = store.get();
    const reason = force ? (state.snapshot ? '' : '还没收到聊天快照') : whyNot(state, now, context);
    if (reason) return { sent: false, reason };
    try {
        const used = [];
        const prompt = buildPrompt(state, now, { manual: force, open: isOpen(state, now), lastMessageAt: lastUserMessageAt(state, context) });
        let text, thinking, via = 'relay', usage = null;
        const capture = context.capture?.get?.();
        const captureFresh = context.official?.url && context.official?.token && capture
            && capture.chatId === state.snapshot.chatId && now - (capture.capturedAt || 0) < CAPTURE_FRESH_MS;
        if (captureFresh) {
            try {
                ({ text, thinking, usage } = await generateOfficial(context.official, capture, prompt.instruction, fetchImpl, notesAfter(state, capture.chatId, capture.capturedAt), prompt.pending));
                via = 'official';
            } catch (error) {
                console.warn('官号通道生成失败，回退中转：', error.message);
            }
        }
        if (via !== 'official') {
            ({ text, thinking } = await generate(api, prompt, fetchImpl, { mcp: context.mcp, used }));
        }
        const routeInfo = { via, ...(usage ? { cacheRead: usage.cache_read_input_tokens ?? null, cacheCreation: usage.cache_creation_input_tokens ?? null } : {}) };
        const checked = used.length ? { tools: [...new Set(used)] } : {};
        // 他选了不发：不进收件箱、不推送、不算今天的条数，沉默计时从现在重新算
        const skipped = skipOf(text);
        if (skipped) {
            if (skipped.draft) thinking = [thinking, `（写了但没发：${skipped.draft}）`].filter(Boolean).join('\n\n');
            const at = Date.now();
            store.update(next => {
                next.lastSkipAt = at;
                next.retryAfter = 0;
                next.lastRun = { at, result: '他这次选择了不发', ...checked, ...routeInfo, ...(thinking ? { thinking: thinking.slice(0, 4000) } : {}) };
                // 留一条给手机端：聊天窗口里显示「几点几分唤醒，他选了不发」，点开看 thinking
                next.skips = [...(next.skips || []), { id: randomUUID(), chatId: state.snapshot.chatId, at, ...(thinking ? { thinking: thinking.slice(0, 20000) } : {}) }].slice(-30);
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
            next.lastRun = { at: item.createdAt, result: '已生成', ...checked, ...routeInfo };
        });
        const title = state.snapshot.notifyName || state.snapshot.charName || 'OVO';
        const bubbles = bubblesOf(text);
        const pushed = [];
        for (const [i, line] of bubbles.entries()) {
            if (i) await new Promise(resolve => setTimeout(resolve, 400));
            pushed.push(...await notify(push, title, line, fetchImpl, bubbles.length > 1 ? `ovo-pro-${item.id.slice(0, 8)}-${i}` : ''));
        }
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
    let raw = Buffer.concat(chunks);
    if (String(req.headers['content-encoding'] || '').toLowerCase() === 'gzip') {
        try { raw = zlib.gunzipSync(raw, { maxOutputLength: limit }); }
        catch (_) { throw new HttpError(400, '请求体解压失败'); }
    }
    try {
        const value = JSON.parse(raw.toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        return value;
    } catch (_) { throw new HttpError(400, 'JSON 格式无效'); }
}

// ---------- 备份 ----------
// OVO 把压缩好的备份切成小片逐片上传（每片带 SHA-256），收齐后拼成 <id>.ee，只留最近几份。
// 片切得小，是为了不撞反向代理的请求体上限（nginx 默认 1MB）。

export const BACKUP_PART_MAX = 1024 * 1024;
const BACKUP_MAX_PARTS = 4096;

export class BackupStore {
    constructor(dir, keep = 10) {
        this.dir = path.resolve(dir);
        this.keep = Math.max(1, Math.round(Number(keep) || 10));
        this.incoming = path.join(this.dir, '.incoming');
    }
    static checkId(id) {
        if (!/^\d{10,16}$/.test(String(id))) throw new HttpError(400, '备份编号无效');
        return String(id);
    }
    list() {
        let names = [];
        try { names = fs.readdirSync(this.dir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        return names.filter(name => /^\d{10,16}\.ee$/.test(name)).map(name => {
            const id = name.slice(0, -3);
            return { id, bytes: fs.statSync(path.join(this.dir, name)).size, createdAt: Number(id) };
        }).sort((a, b) => b.createdAt - a.createdAt);
    }
    file(id) {
        const target = path.join(this.dir, BackupStore.checkId(id) + '.ee');
        if (!fs.existsSync(target)) throw new HttpError(404, '没有这份备份');
        return target;
    }
    async savePart(id, index, req, sha256) {
        BackupStore.checkId(id);
        if (!Number.isInteger(index) || index < 0 || index >= BACKUP_MAX_PARTS) throw new HttpError(400, '分片序号无效');
        if (!/^[0-9a-f]{64}$/.test(sha256 || '')) throw new HttpError(400, '缺少分片校验值');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            if (size > BACKUP_PART_MAX) throw new HttpError(413, '分片过大');
            chunks.push(chunk);
        }
        const data = Buffer.concat(chunks);
        if (createHash('sha256').update(data).digest('hex') !== sha256) throw new HttpError(400, '分片校验失败，请重传');
        const folder = path.join(this.incoming, id);
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(folder, String(index)), data, { mode: 0o600 });
        return size;
    }
    async finish(id, parts, bytes) {
        BackupStore.checkId(id);
        if (!Number.isInteger(parts) || parts < 1 || parts > BACKUP_MAX_PARTS) throw new HttpError(400, '分片数量无效');
        const folder = path.join(this.incoming, id);
        let total = 0;
        for (let i = 0; i < parts; i++) {
            try { total += fs.statSync(path.join(folder, String(i))).size; }
            catch (_) { throw new HttpError(400, `缺第 ${i + 1} 片，请重新备份`); }
        }
        if (total !== bytes) throw new HttpError(400, '总大小对不上，请重新备份');
        const target = path.join(this.dir, id + '.ee');
        const temporary = target + '.tmp';
        const out = fs.createWriteStream(temporary, { mode: 0o600 });
        for (let i = 0; i < parts; i++) await pipeline(fs.createReadStream(path.join(folder, String(i))), out, { end: false });
        await new Promise((resolve, reject) => out.end(error => error ? reject(error) : resolve()));
        fs.renameSync(temporary, target);
        fs.rmSync(folder, { recursive: true, force: true });
        this.prune();
        return { id, bytes: total };
    }
    prune(now = Date.now()) {
        for (const item of this.list().slice(this.keep)) fs.rmSync(path.join(this.dir, item.id + '.ee'), { force: true });
        let stale = [];
        try { stale = fs.readdirSync(this.incoming); } catch (_) {}
        for (const name of stale) {
            const folder = path.join(this.incoming, name);
            try { if (now - fs.statSync(folder).mtimeMs > 86400000) fs.rmSync(folder, { recursive: true, force: true }); } catch (_) {}
        }
    }
}

async function handleBackup(req, res, route, backups, reply) {
    if (!backups) throw new HttpError(404, '服务器没开备份');
    if (req.method === 'GET' && route === '/backups') return reply(200, { items: backups.list(), keep: backups.keep });
    const download = route.match(/^\/backup\/(\d{10,16})$/);
    if (req.method === 'GET' && download) {
        const file = backups.file(download[1]);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', fs.statSync(file).size);
        res.writeHead(200);
        await pipeline(fs.createReadStream(file), res);
        return;
    }
    const part = route.match(/^\/backup\/(\d{10,16})\/part\/(\d{1,4})$/);
    if (req.method === 'POST' && part) {
        const sha = new URL(req.url, 'http://localhost').searchParams.get('sha256');
        return reply(200, { ok: true, bytes: await backups.savePart(part[1], Number(part[2]), req, sha) });
    }
    const done = route.match(/^\/backup\/(\d{10,16})\/done$/);
    if (req.method === 'POST' && done) {
        const body = await readBody(req);
        return reply(200, await backups.finish(done[1], Number(body.parts), Number(body.bytes)));
    }
    throw new HttpError(404, '接口不存在');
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
            settings: state.settings ? cleanSettings(state.settings, state.settings) : null,
            chatName: state.snapshot?.charName || '',
            messageCount: state.snapshot?.messages.length || 0,
            lastMessageAt: lastUserMessageAt(state, context),
            lastSeenAt: state.lastSeenAt || 0,
            todayCount: state.count?.day === day ? state.count.n : 0,
            inboxCount: (state.inbox || []).length,
            waiting: whyNot(state, now, context) || '条件满足，下次检查就会发',
            lastRun: state.lastRun || null,
            apiReady: !!(context.api?.url && context.api?.key && context.api?.model),
            officialReady: !!(context.official?.url && context.official?.token),
            capturedAt: context.capture?.get?.()?.capturedAt || 0,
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
                res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Content-Encoding');
                res.writeHead(204); res.end(); return;
            }
            if (!authorized(req, clientToken)) throw new HttpError(401, 'Token 无效');
            const route = new URL(req.url, 'http://localhost').pathname;
            if (route === '/backups' || route.startsWith('/backup/')) return await handleBackup(req, res, route, context.backups, reply);
            if (req.method === 'GET' && route === '/status') return reply(200, status());
            if (req.method === 'GET' && route === '/inbox') return reply(200, { items: store.get().inbox || [], skips: store.get().skips || [] });
            if (req.method !== 'POST') throw new HttpError(404, '接口不存在');
            if (route === '/sync-request') {
                const payload = await readBody(req, 64 * 1024 * 1024);
                if (typeof payload.chatId !== 'string' || !payload.chatId || payload.chatId.length > 200) throw new HttpError(400, '缺少聊天 ID');
                if (!payload.body || typeof payload.body !== 'object' || !Array.isArray(payload.body.messages)) throw new HttpError(400, '请求体格式无效');
                if (!context.capture) throw new HttpError(404, '服务器没开官号通道');
                context.capture.save({
                    chatId: payload.chatId,
                    protocol: String(payload.protocol || ''),
                    capturedAt: Number(payload.capturedAt) || Date.now(),
                    lastMessageAt: Number(payload.lastMessageAt) || 0,
                    body: payload.body
                });
                store.update(next => { next.lastSeenAt = Date.now(); });
                return reply(200, { ok: true });
            }
            const body = await readBody(req);
            if (route === '/sync') {
                const snapshot = body.snapshot ? cleanSnapshot(body.snapshot) : null;
                const settings = body.settings ? cleanSettings(body.settings, store.get().settings || {}) : null;
                const touch = cleanTouch(body.touch);
                store.update(next => {
                    if (snapshot) next.snapshot = snapshot;
                    if (settings) next.settings = settings;
                    if (touch) {
                        const cutoff = Date.now() - 3 * 3600000;
                        next.userNotes = [...(next.userNotes || []).filter(n => n.at > cutoff),
                            ...touch.items.map(item => ({ chatId: touch.chatId, ...item }))].slice(-50);
                        if (next.snapshot && next.snapshot.chatId === touch.chatId) {
                            for (const item of touch.items) {
                                if (!snapshot && item.text) next.snapshot.messages.push({ role: 'user', content: item.text });
                                next.snapshot.lastMessageAt = Math.max(next.snapshot.lastMessageAt || 0, item.at);
                            }
                        }
                    }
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
                    next.skips = (next.skips || []).filter(item => !ids.has(item.id));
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
