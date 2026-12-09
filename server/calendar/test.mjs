// 用一个假的 iCloud 日历服务器把整条路跑一遍：发现日历 → 写 → 看 → 删，外加 MCP 协议和令牌。
import assert from 'node:assert/strict';
import http from 'node:http';
import { CalDavClient } from './caldav.mjs';
import { createCalendarServer, createCalendarTools, JsonStore } from './server.mjs';
import { buildEvent, parseEvents, parseWhen, formatLocal } from './ics.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TZ = 'Asia/Taipei';

// ---- ics ----
{
    const start = parseWhen('2026-12-10 15:00', TZ);
    assert.equal(new Date(start.utc).toISOString(), '2026-12-10T07:00:00.000Z');
    assert.equal(parseWhen('2026-12-10T15:00+08:00', TZ).utc, start.utc);
    assert.equal(parseWhen('2026-12-10', TZ).allDay, true);
    assert.throws(() => parseWhen('明天下午', TZ));
    const letter = '宝宝，\n今天下雨，记得带伞。分号;逗号,反斜杠\\ 都要转义。' + '很长的一句话'.repeat(30);
    const ics = buildEvent({ uid: 'ovo-x', title: '看牙', start, end: null, notes: letter, alarmMinutes: 15, author: '4.6', now: Date.UTC(2026, 11, 9) });
    assert.ok(ics.split('\r\n').every(line => Buffer.byteLength(line) <= 75), '每行不超过 75 字节');
    assert.ok(ics.includes('TRIGGER:-PT15M'));
    const [event] = parseEvents(ics, TZ);
    assert.equal(event.notes, letter);
    assert.equal(event.title, '看牙');
    assert.equal(event.author, '4.6');
    assert.equal(event.end.utc - event.start.utc, 30 * 60000);
    const tzEvent = parseEvents('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:开会\r\nDTSTART;TZID=America/New_York:20261210T090000\r\nDTEND;TZID=America/New_York:20261210T100000\r\nEND:VEVENT\r\nEND:VCALENDAR', TZ)[0];
    assert.equal(formatLocal(tzEvent.start.utc, TZ), '2026-12-10 周四 22:00');
    const allDay = buildEvent({ uid: 'b', title: '纪念日', start: parseWhen('2026-12-24', TZ), alarmMinutes: 0 });
    assert.ok(allDay.includes('DTSTART;VALUE=DATE:20261224') && allDay.includes('DTEND;VALUE=DATE:20261225') && allDay.includes('TRIGGER:PT0S'));
}

// ---- 假 iCloud ----
const store = new Map(); // path -> ics
store.set('/123/calendars/home/her-1.ics', 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:her-1\r\nSUMMARY:组会\r\nDTSTART:20261210T020000Z\r\nDTEND:20261210T030000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
const AUTH = 'Basic ' + Buffer.from('kk@example.com:abcd-efgh-ijkl-mnop').toString('base64');
const fake = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    if (req.headers.authorization !== AUTH) { res.writeHead(401); res.end(); return; }
    const p = new URL(req.url, 'http://x').pathname;
    const ms = (body.match(/time-range start="(\w+)" end="(\w+)"/) || []);
    const toMs = s => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13));
    const xml = inner => { res.writeHead(207, { 'Content-Type': 'text/xml' }); res.end(`<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${inner}</multistatus>`); };
    if (req.method === 'PROPFIND' && p === '/') return xml('<response><href>/</href><propstat><prop><current-user-principal><href>/123/principal/</href></current-user-principal></prop></propstat></response>');
    if (req.method === 'PROPFIND' && p === '/123/principal/') return xml('<response><href>/123/principal/</href><propstat><prop><C:calendar-home-set><href xmlns="DAV:">/123/calendars/</href></C:calendar-home-set></prop></propstat></response>');
    if (req.method === 'PROPFIND' && p === '/123/calendars/') return xml(
        '<response><href>/123/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response>' +
        '<response><href>/123/calendars/home/</href><propstat><prop><displayname>日历</displayname><resourcetype><collection/><C:calendar/></resourcetype><C:supported-calendar-component-set><C:comp name=\'VEVENT\'/><C:comp name=\'VTODO\'/></C:supported-calendar-component-set></prop></propstat></response>' +
        '<response><href>/123/calendars/tasks/</href><propstat><prop><displayname>提醒事项</displayname><resourcetype><collection/><C:calendar/></resourcetype><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set></prop></propstat></response>');
    if (req.method === 'REPORT') {
        const [from, to] = [toMs(ms[1]), toMs(ms[2])];
        const hits = [...store].filter(([k, v]) => k.startsWith(p) && parseEvents(v, 'UTC').some(e => e.start.utc < to && (e.end?.utc ?? e.start.utc) > from));
        return xml(hits.map(([k, v]) => `<response><href>${k}</href><propstat><prop><getetag>"1"</getetag><C:calendar-data>${v.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</C:calendar-data></prop></propstat></response>`).join(''));
    }
    if (req.method === 'PUT') { if (store.has(p)) { res.writeHead(412); res.end(); return; } store.set(p, body); res.writeHead(201); res.end(); return; }
    if (req.method === 'DELETE') { res.writeHead(store.delete(p) ? 204 : 404); res.end(); return; }
    res.writeHead(405); res.end();
});
await new Promise(r => fake.listen(0, '127.0.0.1', r));
const davUrl = `http://127.0.0.1:${fake.address().port}/`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-cal-'));
const now = () => Date.UTC(2026, 11, 9, 10, 0); // 台北 12/9 18:00
const tools = createCalendarTools({ caldav: new CalDavClient({ url: davUrl, username: 'kk@example.com', password: 'abcd-efgh-ijkl-mnop' }), store: new JsonStore(path.join(dir, 'events.json')), timeZone: TZ, now });
const TOKEN = 'x'.repeat(32);
const server = createCalendarServer({ token: TOKEN, allowedOrigins: ['https://kk.github.io'], tools });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const mcpUrl = `http://127.0.0.1:${server.address().port}/mcp`;
let id = 1, session = '';
const rpc = async (method, params, headers = {}) => {
    const r = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${TOKEN}`, ...(session ? { 'Mcp-Session-Id': session } : {}), ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
    if (r.headers.get('mcp-session-id')) session = r.headers.get('mcp-session-id');
    return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
};

try {
    // 令牌、来源
    let r = await fetch(mcpUrl, { method: 'POST', headers: { Authorization: 'Bearer nope', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 401);
    r = await fetch(mcpUrl, { method: 'OPTIONS', headers: { Origin: 'https://kk.github.io' } });
    assert.equal(r.status, 204);
    assert.match(r.headers.get('access-control-allow-headers'), /Mcp-Session-Id/);
    r = await fetch(mcpUrl, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    assert.equal(r.status, 403);

    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.body.result.serverInfo.name, 'ovo-calendar');
    assert.ok(session);
    const listed = await rpc('tools/list', {});
    assert.deepEqual(listed.body.result.tools.map(t => t.name), ['calendar_write', 'calendar_list', 'calendar_delete']);

    const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).body.result;
    let out = await call('calendar_write', { title: '早点睡', start: '2026-12-09 23:30', letter: '宝宝，\n到点了，手机放下。', alarm_minutes: 0 });
    assert.equal(out.isError, false, out.content[0].text);
    assert.match(out.content[0].text, /「日历」.*2026-12-09 周三 23:30「早点睡」.*备注里有你的信.*准点提醒/);
    const myId = out.content[0].text.match(/编号 (\w+)/)[1];
    const written = [...store].find(([k]) => k.includes('ovo-'))[1];
    assert.ok(written.includes('X-OVO-AUTHOR:4.6') && written.includes('DTSTART:20261209T153000Z'));

    out = await call('calendar_write', { title: '过去的', start: '2026-12-01 10:00' });
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /已经过了/);

    out = await call('calendar_list', { from: '2026-12-09', days: 2 });
    const text = out.content[0].text;
    assert.match(text, /12-09 周三 23:30–00:00「早点睡」（日历，你写的，编号 \w+）\n {4}信：宝宝，/);
    assert.match(text, /12-10 周四 10:00–11:00「组会」（日历）$/m);
    assert.ok(text.indexOf('早点睡') < text.indexOf('组会'), '按时间排');

    out = await call('calendar_delete', { id: 'her-1' });
    assert.equal(out.isError, true, '她的日程删不了');
    out = await call('calendar_delete', { id: myId });
    assert.equal(out.isError, false, out.content[0].text);
    assert.ok(![...store.keys()].some(k => k.includes('ovo-')));
    assert.ok(store.has('/123/calendars/home/her-1.ics'));

    // 通知不回内容
    r = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    assert.equal(r.status, 202);

    // 密码错
    const bad = createCalendarTools({ caldav: new CalDavClient({ url: davUrl, username: 'kk@example.com', password: 'wrong' }), store: new JsonStore(path.join(dir, 'b.json')), timeZone: TZ, now });
    await assert.rejects(bad.call('calendar_list', {}), /App 专用密码/);
    console.log('日历 MCP：全部通过');
} finally {
    server.close(); fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
}
