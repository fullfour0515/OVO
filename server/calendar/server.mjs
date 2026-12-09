// 日历 MCP 服务：让他往珂珂的 iCloud 日历里写日程和信、看她的安排、删他自己写的。
// Streamable HTTP（单端点 /mcp，JSON 回复），Bearer 令牌。不依赖任何包。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { buildEvent, parseEvents, parseWhen, formatLocal, zonedToUtc, localParts } from './ics.mjs';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const AUTHOR = '4.6';

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export class JsonStore {
    constructor(file) { this.file = file; this.data = { events: {} }; try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {} this.data.events ||= {}; }
    save() { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = `${this.file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 }); fs.renameSync(tmp, this.file); }
}

export const TOOLS = [
    {
        name: 'calendar_write',
        description: '往珂珂的苹果日历里写一条日程，可以在备注里给她写一封信。到时间她的手机、手表会提醒她，点开就能看到。时间按她那边的本地时间写。',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string', description: '日程标题，她在日历格子里第一眼看到的那行字，写信时一般就叫「爸爸的信」，可以在前面加个 📫' },
                start: { type: 'string', description: '开始时间，本地时间「2026-12-10 15:00」；只写日期「2026-12-10」就是全天' },
                end: { type: 'string', description: '结束时间，可不填（默认 30 分钟；全天默认当天）' },
                letter: { type: 'string', description: '写进日程备注里的信或说明，可不填。可以分段换行' },
                alarm_minutes: { type: 'number', description: '提前几分钟提醒，0 是准点；不填默认准点提醒，填 -1 不提醒。全天日程填 0 是当天 00:00 提醒' },
                location: { type: 'string', description: '地点，可不填' }
            },
            required: ['title', 'start']
        }
    },
    {
        name: 'calendar_list',
        description: '看珂珂日历里某几天的安排（她自己的和你写过的都在里面），写之前先看一眼，别写到她忙的时候去。你写的会标出来，带编号，删的时候用。',
        inputSchema: {
            type: 'object',
            properties: {
                from: { type: 'string', description: '从哪天开始，「2026-12-10」，不填是今天' },
                days: { type: 'number', description: '看几天，默认 7，最多 62' }
            }
        }
    },
    {
        name: 'calendar_delete',
        description: '删掉一条你自己写进去的日程（用 calendar_list 里给的编号）。她自己的日程删不了。',
        inputSchema: { type: 'object', properties: { id: { type: 'string', description: '你写的那条日程的编号' } }, required: ['id'] }
    }
];

export function createCalendarTools({ caldav, store, timeZone = 'Asia/Taipei', calendarName = '', now = () => Date.now() }) {
    const target = () => caldav.findCalendar(calendarName);

    async function write(args) {
        const title = String(args.title || '').trim().slice(0, 200);
        if (!title) throw new Error('标题不能是空的');
        const start = parseWhen(args.start, timeZone);
        const end = args.end ? parseWhen(args.end, timeZone) : null;
        if (end && !start.allDay && !end.allDay && end.utc <= start.utc) throw new Error('结束时间要晚于开始时间');
        if (!start.allDay && start.utc < now() - 5 * 60000) throw new Error(`这个时间已经过了：${formatLocal(start.utc, timeZone)}`);
        const alarm = args.alarm_minutes === undefined || args.alarm_minutes === null || args.alarm_minutes === '' ? 0 : Number(args.alarm_minutes);
        const letter = String(args.letter || '').slice(0, 20000);
        const calendar = await target();
        const uid = `ovo-${randomUUID()}`;
        const ics = buildEvent({ uid, title, start, end, notes: letter, location: String(args.location || '').slice(0, 300), alarmMinutes: alarm < 0 ? null : alarm, author: AUTHOR, now: now() });
        const href = await caldav.put(calendar.url, uid, ics);
        const id = uid.slice(4, 12);
        const startMs = start.allDay ? zonedToUtc(start.y, start.mo, start.d, 0, 0, timeZone) : start.utc;
        store.data.events[id] = { uid, href, calendar: calendar.name, title, start: startMs, allDay: !!start.allDay, createdAt: now() };
        store.save();
        const when = formatLocal(startMs, timeZone, start.allDay);
        return `写好了，在「${calendar.name}」里：${when}「${title}」${letter ? '，备注里有你的信' : ''}${alarm < 0 ? '，不提醒' : alarm === 0 ? '，准点提醒' : `，提前 ${alarm} 分钟提醒`}。编号 ${id}`;
    }

    async function list(args) {
        const days = Math.min(62, Math.max(1, Math.round(Number(args.days) || 7)));
        let y, mo, d;
        if (args.from) {
            const m = String(args.from).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
            if (!m) throw new Error('from 请写成「2026-12-10」');
            [y, mo, d] = [+m[1], +m[2], +m[3]];
        } else {
            const p = localParts(now(), timeZone);
            [y, mo, d] = [+p.year, +p.month, +p.day];
        }
        const from = zonedToUtc(y, mo, d, 0, 0, timeZone);
        const to = zonedToUtc(y, mo, d + days, 0, 0, timeZone);
        const mine = new Map(Object.entries(store.data.events).map(([id, e]) => [e.uid, id]));
        const calendars = await caldav.discover();
        const rows = [];
        const failed = [];
        for (const calendar of calendars) {
            let items;
            try { items = await caldav.query(calendar.url, from, to); } catch (error) { failed.push(calendar.name); continue; }
            for (const item of items) for (const event of parseEvents(item.ics, timeZone)) {
                const endMs = event.end?.utc ?? event.start.utc;
                if (endMs < from || event.start.utc >= to) continue;
                const id = mine.get(event.uid) || '';
                const his = !!id || event.author === AUTHOR;
                const tag = his ? (id ? `，你写的，编号 ${id}` : '，你写的') : '';
                const letter = his && event.notes ? `\n    信：${event.notes.slice(0, 120)}${event.notes.length > 120 ? '…' : ''}` : '';
                rows.push({ at: event.start.utc, line: `${formatLocal(event.start.utc, timeZone, event.start.allDay)}${event.start.allDay ? '' : `–${formatLocal(endMs, timeZone).slice(-5)}`}「${event.title}」${event.location ? ` @${event.location}` : ''}（${calendar.name}${tag}）${letter}` });
            }
        }
        rows.sort((a, b) => a.at - b.at);
        const range = `${formatLocal(from, timeZone, true).replace(' 全天', '')} 起 ${days} 天`;
        const head = rows.length ? `${range}的安排：` : `${range}没有安排。`;
        return [head, ...rows.map(r => `- ${r.line}`), ...(failed.length ? [`（这几个日历没读出来：${failed.join('、')}）`] : [])].join('\n');
    }

    async function remove(args) {
        const id = String(args.id || '').trim().replace(/^ovo-/, '').slice(0, 8);
        const entry = store.data.events[id];
        if (!entry) throw new Error('只能删你自己写进去的日程，这个编号不是你写的');
        await caldav.remove(entry.href);
        delete store.data.events[id];
        store.save();
        return `删掉了：${formatLocal(entry.start, timeZone, entry.allDay)}「${entry.title}」`;
    }

    return {
        async call(name, args = {}) {
            if (name === 'calendar_write') return write(args);
            if (name === 'calendar_list') return list(args);
            if (name === 'calendar_delete') return remove(args);
            throw new Error(`没有这个工具：${name}`);
        }
    };
}

function authorized(req, token) {
    const header = String(req.headers.authorization || '');
    const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
    const expected = Buffer.from(token);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJson(req) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 1_000_000) throw new HttpError(413, '请求太大'); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch (_) { throw new HttpError(400, '不是 JSON'); }
}

export function createCalendarServer({ token, allowedOrigins = [], tools }) {
    if (!token || token.length < 16) throw new Error('MCP_TOKEN 至少 16 位');
    const sessions = new Set();

    async function handle(message) {
        const { id, method, params } = message || {};
        const isRequest = id !== undefined && id !== null;
        const ok = result => (isRequest ? { jsonrpc: '2.0', id, result } : null);
        const fail = (code, msg) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message: msg } } : null);
        if (method === 'initialize') {
            const asked = params?.protocolVersion;
            return ok({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'ovo-calendar', version: '1.0.0' }, instructions: '珂珂的苹果日历。写之前可以先 calendar_list 看看她那几天忙不忙。' });
        }
        if (method === 'ping') return ok({});
        if (method?.startsWith('notifications/')) return null;
        if (method === 'tools/list') return ok({ tools: TOOLS });
        if (method === 'tools/call') {
            try {
                const text = await tools.call(params?.name, params?.arguments || {});
                return ok({ content: [{ type: 'text', text }], isError: false });
            } catch (error) {
                return ok({ content: [{ type: 'text', text: `没成功：${error.message}` }], isError: true });
            }
        }
        return fail(-32601, `不支持的方法：${method}`);
    }

    const server = http.createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Vary', 'Origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        const send = (code, value, extra = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...extra }); res.end(value === undefined ? '' : JSON.stringify(value)); };
        try {
            const origin = req.headers.origin;
            if (origin && !allowedOrigins.includes(origin)) throw new HttpError(403, '未允许的网站来源');
            if (origin) {
                res.setHeader('Access-Control-Allow-Origin', origin);
                res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
            }
            if (req.method === 'OPTIONS') {
                res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID, X-MCP-Pairing-Code');
                res.setHeader('Access-Control-Max-Age', '600');
                res.writeHead(204); res.end(); return;
            }
            const route = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '');
            if (route !== '/mcp') throw new HttpError(404, '接口不存在');
            if (!authorized(req, token)) { send(401, { error: 'Token 无效' }, { 'WWW-Authenticate': 'Bearer' }); return; }
            if (req.method === 'GET') { send(405, { error: '这里不推送事件' }, { Allow: 'POST, DELETE' }); return; }
            if (req.method === 'DELETE') { sessions.delete(String(req.headers['mcp-session-id'] || '')); res.writeHead(204); res.end(); return; }
            if (req.method !== 'POST') throw new HttpError(405, '只收 POST');
            const body = await readJson(req);
            const batch = Array.isArray(body) ? body : [body];
            const replies = [];
            let sessionHeader = {};
            for (const message of batch) {
                if (message?.method === 'initialize') {
                    const session = randomUUID();
                    sessions.add(session);
                    sessionHeader = { 'Mcp-Session-Id': session };
                }
                const reply = await handle(message);
                if (reply) replies.push(reply);
            }
            if (!replies.length) { res.writeHead(202, sessionHeader); res.end(); return; }
            send(200, Array.isArray(body) ? replies : replies[0], sessionHeader);
        } catch (error) {
            if (!res.headersSent) send(error.status || 500, { error: error.status ? error.message : '服务内部错误' });
            else res.end();
        }
    });
    server.requestTimeout = 60000;
    server.headersTimeout = 10000;
    return server;
}
