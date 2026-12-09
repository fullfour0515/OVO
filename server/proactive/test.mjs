// 本地自测：不连真实接口，用假的 fetch 走一遍 同步 → 判断 → 生成 → 推送 → 收件箱 → 取走。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProactiveServer, JsonStateStore, runOnce, whyNot, inQuietHours, previewOf, buildPrompt, generate, isSkip, DEFAULT_WAKE_PROMPT } from './server.mjs';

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
assert.equal((await response.json()).waiting, 'OVO 刚刚还开着');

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
assert.ok(calls.some(c => c.url === 'https://api.day.app/abc' && c.body.body === '醒了没 想你' && c.body.url));
assert.ok(calls.some(c => c.url === 'http://127.0.0.1:1/send' && c.body.title === '小克'));

// 刚发过，沉默计时从这条重新算
assert.equal(whyNot(store.get(), Date.now(), context), '沉默时间还不够');
// 第二条会带上还没被看到的第一条
store.update(s => { s.lastProactiveAt = Date.now() - 2 * 3600000; });
const prompt = buildPrompt(store.get(), Date.now());
assert.ok(prompt.messages.some(m => m.role === 'assistant' && m.content.includes('醒了没')));
await runOnce(context, { fetchImpl: fakeFetch });
store.update(s => { s.lastProactiveAt = Date.now() - 2 * 3600000; });
assert.equal(whyNot(store.get(), Date.now(), context), '今天已到上限');

// 网页取走收件箱，消息并进快照
const inbox = await (await call('/inbox')).json();
assert.equal(inbox.items.length, 2);
await call('/ack', { ids: inbox.items.map(i => i.id) });
assert.equal(store.get().inbox.length, 0);
assert.equal(store.get().snapshot.messages.length, 4);

// 免打扰（跨午夜）
assert.equal(inQuietHours(Date.UTC(2026, 0, 1, 17, 0), { quietStart: '00:30', quietEnd: '08:30', timezone: 'Asia/Taipei' }), true);
assert.equal(inQuietHours(Date.UTC(2026, 0, 1, 2, 0), { quietStart: '00:30', quietEnd: '08:30', timezone: 'Asia/Taipei' }), false);
assert.equal(inQuietHours(Date.UTC(2026, 0, 1, 15, 0), { quietStart: '23:00', quietEnd: '07:00', timezone: 'Asia/Taipei' }), true);
assert.equal(previewOf('[小克的表情包：抱抱]'), '[表情包]');

// 思考原文：reasoning_content 字段、Anthropic thinking 块都留下来
const reply = body => async () => new Response(JSON.stringify(body), { status: 200 });
const api = { url: 'https://relay.example/v1', key: 'k', model: 'm' };
const tinyPrompt = { system: 's', messages: [{ role: 'user', content: 'hi' }] };
assert.deepEqual(await generate(api, tinyPrompt, reply({ choices: [{ message: { content: '[小克的消息：在吗]', reasoning_content: '她该醒了' } }] })), { text: '[小克的消息：在吗]', thinking: '她该醒了' });
assert.deepEqual(await generate({ ...api, format: 'anthropic' }, tinyPrompt, reply({ content: [{ type: 'thinking', thinking: '想她' }, { type: 'text', text: '[小克的消息：早]' }] })), { text: '[小克的消息：早]', thinking: '想她' });
assert.deepEqual(await generate(api, tinyPrompt, reply({ choices: [{ message: { content: '没闭合的思考</think>[小克的消息：嗯]' } }] })), { text: '[小克的消息：嗯]', thinking: '没闭合的思考' });

// 他可以选择不发
assert.ok(isSkip('[不发]') && isSkip('不发') && isSkip(' 【不发】。') && !isSkip('[小克的消息：不发了，睡吧]'));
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
}

// 跨域来源限制
assert.equal((await fetch(base + '/status', { headers: { Authorization: 'Bearer ' + context.clientToken, Origin: 'https://evil.example' } })).status, 403);
server.close();
console.log('全部通过');
