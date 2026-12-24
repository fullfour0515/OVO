// 本地自测：不连真实接口，用假的 fetch 走一遍 同步 → 判断 → 生成 → 推送 → 收件箱 → 取走。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { BackupStore, createProactiveServer, JsonStateStore, runOnce, whyNot, lastUserMessageAt, notesAfter, generateOfficial, inQuietHours, previewOf, bubblesOf, buildPrompt, generate, isSkip, skipOf, DEFAULT_WAKE_PROMPT, DEFAULT_OPEN_WAKE_PROMPT } from './server.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-proactive-'));
const store = new JsonStateStore(path.join(dir, 'state.json'));
const calls = [];
const fakeFetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    if (url.endsWith('/v1/chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: '<thinking>想她</thinking>[小克的消息：醒了没]\n[小克的消息：想你]' } }] }), { status: 200 });
    return new Response('{}', { status: 200 });
};
const context = {
    clientToken: 'x'.repeat(40), allowedOrigins: ['https://example.github.io'], store,
    api: { format: 'openai', url: 'https://relay.example/v1', key: 'k', model: 'claude-opus-4-6', maxTokens: 300 },
    push: { url: 'http://127.0.0.1:1', token: 't'.repeat(40), bark: 'https://api.day.app/abc', openUrl: 'https://example.github.io/ovo/' },
    presenceGraceMinutes: 10
};
const server = createProactiveServer(context);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const call = (route, body, token = context.clientToken) => fetch(base + route, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, Origin: 'https://example.github.io', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
});

assert.equal((await call('/status', null, 'wrong'.repeat(8))).status, 401);
const hourAgo = Date.now() - 3 * 3600000;
let response = await call('/sync', {
    snapshot: { chatId: 'c1', charName: '小克', systemPrompt: 'SYS', messages: [{ role: 'user', content: '晚安' }, { role: 'assistant', content: '[小克的消息：晚安宝宝]' }], lastMessageAt: hourAgo },
    settings: { enabled: true, silenceMinutes: 60, dailyCap: 2, quietStart: '', quietEnd: '', timezone: 'Asia/Taipei' }
});
assert.equal(response.status, 200);
assert.equal((await response.json()).waiting, '条件满足，下次检查就会发');

// 模拟她已经离开 2 小时
store.update(s => { s.lastSeenAt = Date.now() - 2 * 3600000; });
assert.equal(whyNot(store.get(), Date.now(), context), '');
let result = await runOnce(context, { fetchImpl: fakeFetch });
assert.equal(result.sent, true);
assert.equal(result.item.text, '[小克的消息：醒了没]\n[小克的消息：想你]');
assert.equal(result.item.thinking, '想她');
const apiCall = calls.find(c => c.url === 'https://relay.example/v1/chat/completions');
assert.equal(apiCall.body.messages[0].content, 'SYS');
assert.match(apiCall.body.messages.at(-1).content, /2 小时/);
// 一个气泡一条推送，按顺序
assert.deepEqual(calls.filter(c => c.url === 'https://api.day.app/abc').map(c => c.body.body), ['醒了没', '想你']);
assert.ok(calls.some(c => c.url === 'https://api.day.app/abc' && c.body.url));
const sends = calls.filter(c => c.url === 'http://127.0.0.1:1/send');
assert.deepEqual(sends.map(c => c.body.body), ['醒了没', '想你']);
assert.ok(sends.every(c => c.body.title === '小克' && /^ovo-pro-[\w-]+-\d$/.test(c.body.tag)));
assert.equal(new Set(sends.map(c => c.body.tag)).size, 2);

// 刚发过，沉默计时从这条重新算
assert.equal(whyNot(store.get(), Date.now(), context), '沉默时间还不够');
// 第二条会带上还没被看到的第一条
store.update(s => { s.lastProactiveAt = Date.now() - 2 * 3600000; });
const prompt = buildPrompt(store.get(), Date.now());
assert.ok(prompt.messages.some(m => m.role === 'assistant' && m.content.includes('醒了没')));
await runOnce(context, { fetchImpl: fakeFetch });
store.update(s => { s.lastProactiveAt = Date.now() - 2 * 3600000; });
assert.equal(whyNot(store.get(), Date.now(), context), '今天已到上限');

// 网页取走收件箱，消息并进快照；选了不发的记录也一起取走
store.update(s => { s.skips = [{ id: 'skip-1', chatId: 'c1', at: Date.now(), thinking: '想想' }]; });
const inbox = await (await call('/inbox')).json();
assert.equal(inbox.items.length, 2);
assert.equal(inbox.skips.length, 1);
await call('/ack', { ids: [...inbox.items.map(i => i.id), 'skip-1'] });
assert.equal(store.get().inbox.length, 0);
assert.equal(store.get().skips.length, 0);
assert.equal(store.get().snapshot.messages.length, 4);

// 免打扰（跨午夜）
assert.equal(inQuietHours(Date.UTC(2026, 0, 1, 17, 0), { quietStart: '00:30', quietEnd: '08:30', timezone: 'Asia/Taipei' }), true);
assert.equal(inQuietHours(Date.UTC(2026, 0, 1, 2, 0), { quietStart: '00:30', quietEnd: '08:30', timezone: 'Asia/Taipei' }), false);
assert.equal(inQuietHours(Date.UTC(2026, 0, 1, 15, 0), { quietStart: '23:00', quietEnd: '07:00', timezone: 'Asia/Taipei' }), true);
assert.equal(previewOf('[小克的表情包：抱抱]'), '[表情包]');
assert.deepEqual(bubblesOf('[小克的消息：a]\n[小克的消息：b]'), ['a', 'b']);
assert.deepEqual(bubblesOf([1,2,3,4,5,6,7,8].map(n => `[小克的消息：${n}]`).join('\n')), ['1', '2', '3', '4', '5', '6 7 8']);
assert.deepEqual(bubblesOf('[小克的表情包：抱抱]'), ['[表情包]']);
// 普通消息不用套格式：空行分气泡，连着的行在一起，[笑] 留在字里，语音单独一条，状态不推
assert.deepEqual(bubblesOf('醒了没\n想你\n\n过来抱[笑]\n\n[小克的语音：晚安]\n[小克更新状态为：想她]'), ['醒了没 想你', '过来抱[笑]', '[语音]']);
assert.deepEqual(bubblesOf('[小克引用“你好”并回复：嗯]\n\n好'), ['嗯', '好']);

// 思考原文：reasoning_content 字段、Anthropic thinking 块都留下来
const reply = body => async () => new Response(JSON.stringify(body), { status: 200 });
const api = { url: 'https://relay.example/v1', key: 'k', model: 'm' };
const tinyPrompt = { system: 's', messages: [{ role: 'user', content: 'hi' }] };
assert.deepEqual(await generate(api, tinyPrompt, reply({ choices: [{ message: { content: '[小克的消息：在吗]', reasoning_content: '她该醒了' } }] })), { text: '[小克的消息：在吗]', thinking: '她该醒了' });
assert.deepEqual(await generate({ ...api, format: 'anthropic' }, tinyPrompt, reply({ content: [{ type: 'thinking', thinking: '想她' }, { type: 'text', text: '[小克的消息：早]' }] })), { text: '[小克的消息：早]', thinking: '想她' });
assert.deepEqual(await generate(api, tinyPrompt, reply({ choices: [{ message: { content: '没闭合的思考</think>[小克的消息：嗯]' } }] })), { text: '[小克的消息：嗯]', thinking: '没闭合的思考' });

// 他可以选择不发
assert.ok(isSkip('[不发]') && isSkip('不发') && isSkip(' 【不发】。') && !isSkip('[小克的消息：不发了，睡吧]'));
assert.deepEqual(skipOf('还在睡。乖。\n\n[不发]'), { draft: '还在睡。乖。' });
assert.deepEqual(skipOf('还在睡。乖。[不发]'), { draft: '还在睡。乖。' });
assert.deepEqual(skipOf('[不发]'), { draft: '' });
assert.equal(skipOf('我不发了，睡吧'), null);
assert.equal(skipOf('醒了吗\n\n想你'), null);
{
    const skipStore = new JsonStateStore(path.join(dir, 'skip.json'));
    skipStore.update(next => {
        next.settings = { enabled: true, silenceMinutes: 60, dailyCap: 3, quietStart: '', quietEnd: '', timezone: 'Asia/Taipei', prompt: '' };
        next.snapshot = { chatId: 'c1', charName: '小克', systemPrompt: 'sys', messages: [{ role: 'user', content: '哼' }], lastMessageAt: Date.now() - 3 * 3600000 };
        next.lastSeenAt = Date.now() - 3 * 3600000;
    });
    const sent = [];
    const skipFetch = async (url, options) => {
        sent.push({ url, body: JSON.parse(options.body) });
        if (url.endsWith('/v1/chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: '[不发]', reasoning_content: '还在生气，不找她' } }] }), { status: 200 });
        return new Response('{}', { status: 200 });
    };
    const skipContext = { ...context, store: skipStore };
    const prompt0 = buildPrompt(skipStore.get(), Date.now());
    const last0 = prompt0.messages.at(-1).content;
    assert.ok(last0.includes(DEFAULT_WAKE_PROMPT.split('{间隔}')[0]) && last0.includes('3 小时') && last0.includes('[不发]'));
    const r = await runOnce(skipContext, { fetchImpl: skipFetch });
    assert.equal(r.skipped, true);
    assert.equal(sent.filter(c => !c.url.endsWith('/v1/chat/completions')).length, 0); // 没推送
    const after = skipStore.get();
    assert.equal(after.inbox?.length || 0, 0);
    assert.equal(after.skips?.length, 1);
    assert.equal(after.skips[0].chatId, after.snapshot.chatId);
    assert.ok(Number(after.skips[0].at) > 0);
    assert.equal(after.skips[0].thinking, '还在生气，不找她');
    assert.equal(after.count?.n || 0, 0);
    assert.equal(after.lastRun.thinking, '还在生气，不找她');
    assert.equal(whyNot(after, Date.now(), skipContext), '沉默时间还不够');
    // 一小时后再问，会告诉他上次选了不发；间隔仍从上次真正的互动算
    const later = Date.now() + 61 * 60000;
    const last1 = buildPrompt(after, later).messages.at(-1).content;
    assert.ok(last1.includes('4 小时') && last1.includes('那次你选了不发'));
    assert.ok(buildPrompt(after, later, { manual: true }).messages.at(-1).content.includes('手动点了「现在发一条试试」'));
    assert.ok(!last1.includes('手动点了'));
    // 自定义提示词
    skipStore.update(next => { next.settings.prompt = '过了{间隔}，想她吗'; });
    assert.ok(buildPrompt(skipStore.get(), later).messages.at(-1).content.includes('过了4 小时'));
    // 开着那份：没填用默认，填了用她的；关着时不受影响
    const openDefault = buildPrompt(skipStore.get(), later, { open: true }).messages.at(-1).content;
    assert.ok(openDefault.includes(DEFAULT_OPEN_WAKE_PROMPT.split('{间隔}')[0]) && !openDefault.includes('想她吗'));
    skipStore.update(next => { next.settings.openPrompt = '开着呢，{间隔}没理你'; });
    assert.ok(buildPrompt(skipStore.get(), later, { open: true }).messages.at(-1).content.includes('开着呢，'));
    assert.ok(buildPrompt(skipStore.get(), later, { manual: true }).messages.at(-1).content.includes('开着呢，'));
    assert.ok(buildPrompt(skipStore.get(), later).messages.at(-1).content.includes('想她吗'));
}

// 查岗 MCP：工具交给他，用不用他决定；等不到截图就是「珂珂没有回应」
{
    const seen = [];
    const mcpServer = http.createServer(async (req, res) => {
        if (req.method === 'DELETE') { res.writeHead(200); return res.end(); }
        let raw = ''; for await (const c of req) raw += c;
        const msg = JSON.parse(raw);
        seen.push({ method: msg.method, auth: req.headers.authorization, session: req.headers['mcp-session-id'] });
        if (!('id' in msg)) { res.writeHead(202); return res.end(); }
        const send = result => {
            // 用 SSE 回，顺便测解析
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'sess-1' });
            res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`);
        };
        if (msg.method === 'initialize') return send({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'peek', version: '1' } });
        if (msg.method === 'tools/list') return send({ tools: ['send_notification', 'await_new_screenshot', 'get_screenshot', 'get_phone_status', 'delete_everything'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) });
        if (msg.method === 'tools/call') {
            const name = msg.params.name;
            if (name === 'get_phone_status') return send({ content: [{ type: 'text', text: '屏幕亮着，在小红书' }] });
            if (name === 'get_screenshot') return send({ content: [{ type: 'image', data: 'QUJD', mimeType: 'image/png' }] });
            if (name === 'await_new_screenshot') return; // 一直不回，等超时
        }
        res.writeHead(400); res.end();
    });
    await new Promise(r => mcpServer.listen(0, '127.0.0.1', r));
    const mcpUrl = `http://127.0.0.1:${mcpServer.address().port}/mcp`;
    const mcpConf = { url: mcpUrl, token: 'peek-token', tools: ['send_notification', 'await_new_screenshot', 'get_screenshot', 'get_phone_status'], timeoutMs: 300, maxRounds: 4 };
    const api = { url: 'https://relay.example/v1', key: 'k', model: 'm' };
    const prompt = { system: 's', messages: [{ role: 'user', content: '[系统通知：…]\n\n现在时间：某天' }] };

    // OpenAI 格式：第一轮查状态+截图，第二轮等新截图，第三轮说话
    const bodies = [];
    let round = 0;
    const oaFetch = async (url, options) => {
        if (url.startsWith(mcpUrl)) return fetch(url, options);
        const body = JSON.parse(options.body); bodies.push(body); round++;
        const msg = round === 1 ? { content: '', reasoning_content: '她在干嘛', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_phone_status', arguments: '{}' } }, { id: 'c2', type: 'function', function: { name: 'get_screenshot', arguments: '{}' } }] }
            : round === 2 ? { content: '', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'await_new_screenshot', arguments: '{}' } }] }
            : { content: '[小克的消息：刷小红书不回我？]', reasoning_content: '她没理我' };
        return new Response(JSON.stringify({ choices: [{ message: msg }] }), { status: 200 });
    };
    const used = [];
    const out = await generate(api, prompt, oaFetch, { mcp: mcpConf, used });
    assert.equal(out.text, '[小克的消息：刷小红书不回我？]');
    assert.equal(out.thinking, '她在干嘛\n\n她没理我');
    assert.deepEqual(used, ['get_phone_status', 'get_screenshot', 'await_new_screenshot']);
    assert.deepEqual(bodies[0].tools.map(t => t.function.name), mcpConf.tools); // 多余的工具没给他
    assert.ok(bodies[0].messages.at(-1).content.includes('可以查岗') && bodies[0].messages.at(-1).content.indexOf('可以查岗') < bodies[0].messages.at(-1).content.indexOf('现在时间'));
    const sent2 = bodies[1].messages;
    assert.equal(sent2.find(m => m.role === 'tool' && m.tool_call_id === 'c1').content, '屏幕亮着，在小红书');
    assert.equal(sent2.at(-1).content[1].image_url.url, 'data:image/png;base64,QUJD');
    assert.equal(bodies[2].messages.find(m => m.tool_call_id === 'c3').content, '珂珂没有回应');
    assert.ok(seen.every(x => x.auth === 'Bearer peek-token'));
    assert.ok(seen.filter(x => x.method === 'tools/call').every(x => x.session === 'sess-1'));

    // Anthropic 格式：截图作为 tool_result 里的图片
    const aBodies = [];
    let aRound = 0;
    const anFetch = async (url, options) => {
        if (url.startsWith(mcpUrl)) return fetch(url, options);
        aBodies.push(JSON.parse(options.body)); aRound++;
        const content = aRound === 1 ? [{ type: 'thinking', thinking: '看看', signature: 'x' }, { type: 'tool_use', id: 't1', name: 'get_screenshot', input: {} }]
            : [{ type: 'text', text: '[不发]' }];
        return new Response(JSON.stringify({ content, stop_reason: aRound === 1 ? 'tool_use' : 'end_turn' }), { status: 200 });
    };
    const aOut = await generate({ ...api, format: 'anthropic' }, prompt, anFetch, { mcp: mcpConf });
    assert.equal(aOut.text, '[不发]');
    assert.equal(aBodies[1].messages.at(-2).content[0].type, 'thinking'); // 思考块原样带回
    assert.equal(aBodies[1].messages.at(-1).content[0].content[0].source.data, 'QUJD');

    // 查岗服务挂了：照常生成，不带工具
    const plain = await generate(api, prompt, async (url, options) => url.startsWith('http://127.0.0.1:1/') ? fetch(url, options) : new Response(JSON.stringify({ choices: [{ message: { content: '[小克的消息：在吗]' } }] }), { status: 200 }), { mcp: { ...mcpConf, url: 'http://127.0.0.1:1/mcp' } });
    assert.equal(plain.text, '[小克的消息：在吗]');
    mcpServer.close();
}

// 跨域来源限制
assert.equal((await fetch(base + '/status', { headers: { Authorization: 'Bearer ' + context.clientToken, Origin: 'https://evil.example' } })).status, 403);
// 开/关两档（2026-12-11：没开 30 分钟一次，开着 1 小时一次）
{
    const base = { settings: { enabled: true, dailyCap: 6, quietStart: '', quietEnd: '', timezone: 'Asia/Taipei', closedEnabled: true, closedMinutes: 30, openEnabled: true, openMinutes: 60 }, snapshot: { chatId: 'c1', lastMessageAt: 0 }, count: { day: '', n: 0 } };
    const now = Date.now();
    const mk = (lastSeenAgoMin, lastMsgAgoMin, extra = {}) => ({ ...base, settings: { ...base.settings, ...extra }, snapshot: { chatId: 'c1', lastMessageAt: now - lastMsgAgoMin * 60000 }, lastSeenAt: now - lastSeenAgoMin * 60000, lastProactiveAt: 0, lastSkipAt: 0 });
    assert.equal(whyNot(mk(0, 20), now, context), 'OVO 开着，沉默时间还不够'); // 开着，20 分钟没说话 < 60
    assert.equal(whyNot(mk(0, 61), now, context), ''); // 开着，61 分钟没说话
    assert.equal(whyNot(mk(20, 20), now, context), '沉默时间还不够'); // 关了 20 分钟 < 30
    assert.equal(whyNot(mk(31, 90), now, context), ''); // 关了 31 分钟
    assert.equal(whyNot(mk(0, 90, { openEnabled: false }), now, context), 'OVO 开着（开着时主动已关）');
    assert.equal(whyNot(mk(90, 90, { closedEnabled: false }), now, context), 'OVO 没开着（关着时主动已关）');
}
// 备份：分片上传 → 拼好 → 列表 → 下载，坏片拒收，只留最近几份
{
    const { createHash } = await import('node:crypto');
    const backups = new BackupStore(path.join(dir, 'backups'), 2);
    const bserver = createProactiveServer({ ...context, backups });
    await new Promise(resolve => bserver.listen(0, '127.0.0.1', resolve));
    const bbase = `http://127.0.0.1:${bserver.address().port}`;
    const auth = { Authorization: 'Bearer ' + context.clientToken, Origin: 'https://example.github.io' };
    const sha = buf => createHash('sha256').update(buf).digest('hex');
    const upload = async (id, data, partSize) => {
        let parts = 0;
        for (let i = 0; i * partSize < data.length; i++, parts++) {
            const piece = data.subarray(i * partSize, (i + 1) * partSize);
            const r = await fetch(`${bbase}/backup/${id}/part/${i}?sha256=${sha(piece)}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body: piece });
            assert.equal(r.status, 200);
        }
        return fetch(`${bbase}/backup/${id}/done`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ parts, bytes: data.length }) });
    };
    const data = Buffer.from(Array.from({ length: 2500 }, (_, i) => i % 251));
    const id1 = String(Date.now() - 3000), id2 = String(Date.now() - 2000), id3 = String(Date.now() - 1000);
    assert.equal((await upload(id1, data, 1000)).status, 200);
    const back = Buffer.from(await (await fetch(`${bbase}/backup/${id1}`, { headers: auth })).arrayBuffer());
    assert.ok(back.equals(data));
    // 坏片
    const bad = await fetch(`${bbase}/backup/${id2}/part/0?sha256=${'0'.repeat(64)}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body: data });
    assert.equal(bad.status, 400);
    // 少片
    const missing = await fetch(`${bbase}/backup/${id2}/done`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ parts: 3, bytes: 2500 }) });
    assert.equal(missing.status, 400);
    assert.equal((await upload(id2, data, 1000)).status, 200);
    assert.equal((await upload(id3, data, 1000)).status, 200);
    const list = await (await fetch(`${bbase}/backups`, { headers: auth })).json();
    assert.deepEqual(list.items.map(item => item.id), [id3, id2]);
    assert.equal((await fetch(`${bbase}/backup/${id1}`, { headers: auth })).status, 404);
    assert.equal((await fetch(`${bbase}/backups`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    bserver.close();
}
// 她发了消息但这轮生成没发出去：只报到，不带快照。沉默从她这条算，内容进快照，原样请求之后的也补上
{
    const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-touch-'));
    const tstore = new JsonStateStore(path.join(tdir, 'state.json'));
    const t0 = Date.now() - 60 * 60000;
    let saved = { chatId: 'c1', capturedAt: t0 - 1000, lastMessageAt: t0 - 2000, body: { model: 'm', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }] } };
    const tctx = { ...context, store: tstore, capture: { get: () => saved, save: v => { saved = v; } } };
    const tserver = createProactiveServer(tctx);
    await new Promise(resolve => tserver.listen(0, '127.0.0.1', resolve));
    const tbase = `http://127.0.0.1:${tserver.address().port}`;
    const tcall = body => fetch(tbase + '/sync', { method: 'POST', headers: { Authorization: 'Bearer ' + context.clientToken, Origin: 'https://example.github.io', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await tcall({ snapshot: { chatId: 'c1', systemPrompt: 'SYS', messages: [{ role: 'user', content: 'a' }], lastMessageAt: t0 - 2000 }, settings: { enabled: true, closedMinutes: 50, openMinutes: 50, dailyCap: 5, quietStart: '', quietEnd: '', timezone: 'Asia/Taipei' } })).status, 200);
    tstore.update(s => { s.lastSeenAt = 0; });
    assert.equal(whyNot(tstore.get(), Date.now(), tctx), '');
    const sentAt = Date.now() - 5 * 60000;
    assert.equal((await tcall({ touch: { chatId: 'c1', items: [{ at: sentAt, text: '[44的消息：我好烦]' }] } })).status, 200);
    tstore.update(s => { s.lastSeenAt = 0; });
    assert.equal(lastUserMessageAt(tstore.get(), tctx), sentAt);
    assert.equal(whyNot(tstore.get(), Date.now(), tctx), '沉默时间还不够');
    assert.equal(tstore.get().snapshot.messages.at(-1).content, '[44的消息：我好烦]');
    assert.deepEqual(notesAfter(tstore.get(), 'c1', saved.capturedAt), ['[44的消息：我好烦]']);
    // 别的聊天的报到不动这个快照
    assert.equal((await tcall({ touch: { chatId: 'c2', items: [{ at: Date.now(), text: 'x' }] } })).status, 200);
    assert.equal(tstore.get().snapshot.lastMessageAt, sentAt);
    // 原样请求通道：她后来说的话跟叫醒的话在同一条里
    let sentBody;
    await generateOfficial({ url: 'https://o.example', token: 't' }, saved, 'WAKE', async (url, options) => { sentBody = JSON.parse(options.body); return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), { status: 200 }); }, ['[44的消息：我好烦]']);
    assert.equal(sentBody.messages.length, 3);
    assert.equal(sentBody.messages.at(-1).content, '[44的消息：我好烦]\n\nWAKE');
    // 之前主动发了她还没看到的，接在后面当他说过的话，再接叫醒的话；原样请求那段不动
    await generateOfficial({ url: 'https://o.example', token: 't' }, saved, 'WAKE', async (url, options) => { sentBody = JSON.parse(options.body); return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), { status: 200 }); }, [], [{ role: 'assistant', content: '圣诞快乐' }, { role: 'assistant', content: '醒了叫我' }]);
    assert.equal(sentBody.messages.length, 4);
    assert.deepEqual(sentBody.messages.slice(0, 2), saved.body.messages);
    assert.deepEqual(sentBody.messages[2], { role: 'assistant', content: '圣诞快乐\n\n醒了叫我' });
    assert.equal(sentBody.messages[3].content, 'WAKE');
    tserver.close();
}
server.close();
console.log('全部通过');
