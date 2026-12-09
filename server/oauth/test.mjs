// 自测：纯函数向量 + 编码自洽 + 服务冒烟（不碰真实账号、不发真实登录）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { xxhash64Hex } from './xxhash64.mjs';
import {
    SYSTEM_INSTRUCTION, applyAnthropicMessagesProtocolConstraints, applyOutputLimits, claudeMaxOutput, claudeOAuthDeviceId, claudeOAuthHeaders,
    encodeClaudeOAuthRequest, parseAuthorizationCode, parseClaudeOAuthUsage,
} from './claude-oauth.mjs';
import { createOAuthServer, CredentialStore, SettingsStore, normalizeCacheSettings, openAiToAnthropicBody, anthropicToOpenAiResponse, openAiUsage, AnthropicSseToOpenAi } from './server.mjs';

// 1) XXHash64 已知向量（含 cch 用的种子）
assert.equal(xxhash64Hex('', 0n), 'ef46db3751d8e999');
assert.equal(xxhash64Hex('abc', 0n), '44bc2cf5ad770999');
assert.equal(xxhash64Hex('x'.repeat(100), 0n), '92f0de5a88a3c094');
assert.equal(xxhash64Hex('hello world', 0x4d659218e32a3268n), '6626964767a58cef');
console.log('✓ XXHash64 向量');

// 2) 授权码解析
assert.equal(parseAuthorizationCode('ABC123#state-x', 'state-x'), 'ABC123');
assert.equal(parseAuthorizationCode('https://localhost:54545/callback?code=ABC123&state=state-x', 'state-x'), 'ABC123');
assert.equal(parseAuthorizationCode('code=ABC123&state=state-x', 'state-x'), 'ABC123');
assert.equal(parseAuthorizationCode('ABC123', 'state-x'), 'ABC123');
assert.equal(parseAuthorizationCode('ABC123#other', 'state-x'), null);
assert.equal(parseAuthorizationCode('  ', 'state-x'), null);
console.log('✓ 授权码解析');

// 3) deviceId 派生（独立拼串核对）
const expectV2 = createHash('sha256').update('omp-claude-device-id-v2\u0000inst-1\u0000acc-1', 'utf8').digest('hex');
assert.equal(claudeOAuthDeviceId('inst-1', 'acc-1'), expectV2);
const expectV1 = createHash('sha256').update('omp-claude-device-id-v1:inst-1', 'utf8').digest('hex');
assert.equal(claudeOAuthDeviceId('inst-1', null), expectV1);
console.log('✓ deviceId 派生');

// 4) 请求编码：指纹、cch 自洽、工具名前缀、metadata、钳制、键序
const credentials = {
    accessToken: 'test-access', refreshToken: 'test-refresh',
    expiresAt: new Date(Date.now() + 3600e3).toISOString(),
    sessionId: 'sess-0001', accountId: '123e4567-e89b-12d3-a456-426614174000',
    email: null, plan: null, deviceId: 'd'.repeat(64), installId: 'inst-1',
    organizationId: null, organizationName: null, requiresLogin: false,
};
const headers = claudeOAuthHeaders(credentials);
const body = {
    model: 'claude-opus-4-6',
    messages: [{ role: 'user', content: 'hello world, this is a fingerprint test' }],
    system: 'You are someone.',
    max_tokens: 100000,
    tools: [{ name: 'get_weather', description: 'x', input_schema: { type: 'object' } }],
    stream: true,
};
applyOutputLimits(body); // 对齐 Kelivo：builder 先钳制，拦截器再签名
const encoded = encodeClaudeOAuthRequest(body, credentials, headers, credentials.sessionId);
const parsed = JSON.parse(encoded);
assert.deepEqual(Object.keys(parsed).slice(0, 6), ['model', 'system', 'messages', 'tools', 'metadata', 'max_tokens']);
assert.match(parsed.system[0].text, /^x-anthropic-billing-header: cc_version=2\.1\.326\.[0-9a-f]{3}; cc_entrypoint=cli; cch=[0-9a-f]{5};$/);
assert.equal(parsed.system[1].text, SYSTEM_INSTRUCTION);
assert.equal(parsed.system[1].cache_control.ttl, '1h');
assert.equal(parsed.system[2].text, 'You are someone.');
assert.equal(parsed.tools[0].name, '_get_weather');
assert.equal(parsed.tools[0].cache_control.ttl, '1h');
assert.equal(parsed.max_tokens, 100000); // opus-4-6 上限已对齐 Kelivo 的 128000，请求 100000 原样保留
const userId = JSON.parse(parsed.metadata.user_id);
assert.equal(userId.device_id, 'd'.repeat(64));
assert.equal(userId.session_id, 'sess-0001');
assert.equal(userId.account_uuid, credentials.accountId);
assert.equal(headers['X-Claude-Code-Session-Id'], 'sess-0001');
assert.ok(headers['anthropic-beta'].includes('extended-cache-ttl-2025-04-11'));
assert.ok(!headers['anthropic-beta'].includes('context-1m-2025-08-07'));
// cch 自洽：把 cch 还原成 00000 重算摘要，末 5 位必须等于嵌进去的值
const embedded = /cch=([0-9a-f]{5});/.exec(encoded)[1];
const zeroed = encoded.replace(`cch=${embedded};`, 'cch=00000;');
assert.equal(xxhash64Hex(zeroed, 0x4d659218e32a3268n).slice(-5), embedded);
console.log('✓ 请求编码与 cch 自洽');

// 4b) 提示缓存三档：关 → 无任何 cache_control、无 extended-cache-ttl beta；
//     5m → ephemeral 无 ttl；默认（不传参）与现状一致（1h）
function encodeVariant(cacheControl) {
    const variantBody = {
        model: 'claude-opus-4-6',
        messages: [{ role: 'user', content: 'cache variant probe message' }],
        system: 'You are someone.',
        tools: [{ name: 'get_weather', description: 'x', input_schema: { type: 'object' } }],
    };
    applyOutputLimits(variantBody);
    const variantHeaders = claudeOAuthHeaders(credentials);
    const args = [variantBody, credentials, variantHeaders, credentials.sessionId];
    if (cacheControl !== undefined) args.push(cacheControl);
    return { parsedBody: JSON.parse(encodeClaudeOAuthRequest(...args)), variantHeaders };
}
const offVariant = encodeVariant(null);
assert.ok(!JSON.stringify(offVariant.parsedBody).includes('cache_control'));
assert.ok(!offVariant.variantHeaders['anthropic-beta'].includes('extended-cache-ttl-2025-04-11'));
const fiveMinVariant = encodeVariant({ type: 'ephemeral' });
assert.deepEqual(fiveMinVariant.parsedBody.system[1].cache_control, { type: 'ephemeral' });
assert.deepEqual(fiveMinVariant.parsedBody.tools[0].cache_control, { type: 'ephemeral' });
assert.ok(!fiveMinVariant.variantHeaders['anthropic-beta'].includes('extended-cache-ttl-2025-04-11'));
const defaultVariant = encodeVariant(undefined);
assert.equal(defaultVariant.parsedBody.system[1].cache_control.ttl, '1h');
assert.ok(defaultVariant.variantHeaders['anthropic-beta'].includes('extended-cache-ttl-2025-04-11'));
console.log('✓ 提示缓存三档编码（关 / 5m / 默认 1h）');

// 4d) Kelivo 协议约束（applyAnthropicMessagesProtocolConstraints）：
// 带 thinking 的请求删 temperature/top_k、top_p 越界删、enabled 时 budget 压到 max_tokens 以下；
// 不带 thinking 时用户设定的采样参数原样保留（删除式，不是改写成 1）
{
    const withThinking = {
        model: 'claude-opus-4-6', max_tokens: 8192, temperature: 0.6, top_k: 40, top_p: 0.99,
        thinking: { type: 'enabled', budget_tokens: 2048 },
        messages: [{ role: 'user', content: 'x' }],
    };
    applyAnthropicMessagesProtocolConstraints(withThinking);
    assert.ok(!('temperature' in withThinking)); // enabled + 0.6 → 发送体无 temperature
    assert.ok(!('top_k' in withThinking));
    assert.equal(withThinking.top_p, 0.99); // 区间内保留
    assert.equal(withThinking.thinking.budget_tokens, 2048); // budget < max_tokens 不动

    const bigBudget = {
        model: 'claude-opus-4-6', max_tokens: 8192, temperature: 0.6,
        thinking: { type: 'enabled', budget_tokens: 8192 },
        messages: [{ role: 'user', content: 'x' }],
    };
    applyAnthropicMessagesProtocolConstraints(bigBudget);
    assert.equal(bigBudget.thinking.budget_tokens, 8192 - 1024); // budget >= max_tokens → 压到 max-1024

    const adaptive = {
        model: 'claude-opus-4-6', max_tokens: 8192, temperature: 0.6, top_p: 0.5,
        thinking: { type: 'adaptive' },
        messages: [{ role: 'user', content: 'x' }],
    };
    applyAnthropicMessagesProtocolConstraints(adaptive);
    assert.ok(!('temperature' in adaptive));
    assert.ok(!('top_p' in adaptive)); // adaptive + top_p 0.5（<0.95）→ 删除

    const noThinking = {
        model: 'claude-opus-4-6', max_tokens: 8192, temperature: 0.6, top_k: 40, top_p: 0.5,
        messages: [{ role: 'user', content: 'x' }],
    };
    applyAnthropicMessagesProtocolConstraints(noThinking);
    assert.equal(noThinking.temperature, 0.6); // 无 thinking → 原样保留
    assert.equal(noThinking.top_k, 40);
    assert.equal(noThinking.top_p, 0.5);

    // 编码层确认：按 buildAttempt 顺序（钳制 → 约束 → 编码）后，发送体里确实没有 temperature
    const wireBody = {
        model: 'claude-opus-4-6', max_tokens: 8192, temperature: 0.6,
        thinking: { type: 'enabled', budget_tokens: 1024 },
        messages: [{ role: 'user', content: 'thinking temperature wire probe' }],
    };
    applyOutputLimits(wireBody);
    applyAnthropicMessagesProtocolConstraints(wireBody);
    const wireParsed = JSON.parse(encodeClaudeOAuthRequest(wireBody, credentials, claudeOAuthHeaders(credentials), credentials.sessionId));
    assert.ok(!('temperature' in wireParsed));
    assert.equal(wireParsed.thinking.type, 'enabled');
}
console.log('✓ Kelivo 协议约束（带 thinking 删采样参数 / 无 thinking 原样保留）');

// 4d) 输出上限按模型定（复刻 Kelivo _claudeMaxOutput + applyClaudeOAuthOutputLimits）
assert.equal(claudeMaxOutput('claude-opus-4-6'), 128000);
assert.equal(claudeMaxOutput('claude-sonnet-4-6'), 128000);
assert.equal(claudeMaxOutput('claude-opus-4-1-20250805'), 32000);
assert.equal(claudeMaxOutput('claude-opus-4-5-20251101'), 64000);
assert.equal(claudeMaxOutput('claude-haiku-4-5-20251001'), 64000);
assert.equal(claudeMaxOutput('claude-3-5-sonnet-20241022'), 8192);
assert.equal(claudeMaxOutput('claude-3-haiku'), 8000); // Kelivo 猜测器原正则只认裸 id/点斜杠后缀，带日期后缀的走它目录命中，不在本函数口径内
assert.equal(claudeMaxOutput('claude-fable-5'), 128000);
assert.equal(claudeMaxOutput('something-else'), 64000);
{
    // 她 Kelivo 日志的原样配方：max_tokens 128000 + budget 32000 → 全部原样通过
    const logShape = { model: 'claude-opus-4-6', max_tokens: 128000, thinking: { type: 'enabled', budget_tokens: 32000 }, messages: [{ role: 'user', content: 'x' }] };
    applyOutputLimits(logShape);
    assert.equal(logShape.max_tokens, 128000);
    assert.equal(logShape.thinking.budget_tokens, 32000);
    const over = { model: 'claude-opus-4-6', max_tokens: 200000, messages: [] };
    applyOutputLimits(over);
    assert.equal(over.max_tokens, 128000); // 超上限 → 钳到 128000
    const missing = { model: 'claude-opus-4-6', messages: [] };
    applyOutputLimits(missing);
    assert.equal(missing.max_tokens, 128000); // 没给 → 补到该模型上限
    const bigBudget = { model: 'claude-opus-4-6', max_tokens: 128000, thinking: { type: 'enabled', budget_tokens: 200000 }, messages: [] };
    applyOutputLimits(bigBudget);
    assert.equal(bigBudget.thinking.budget_tokens, 124000); // reserve 4000 → budget 上限 128000-4000
    assert.equal(bigBudget.max_tokens, 128000);
}
console.log('✓ 输出上限按模型（opus-4-6 → 128000）');

// 4c) 用量解析（fixture 按 Kelivo parseClaudeOAuthUsage 的字段口径推导）
const legacyUsage = parseClaudeOAuthUsage({
    five_hour: { utilization: 32, resets_at: '2026-12-09T11:00:00.000Z' },
    seven_day: { utilization: 91, resets_at: '2026-12-16T08:00:00.000Z' },
    seven_day_opus: { utilization: 12.5, resets_at: '2026-12-16T08:00:00.000Z' },
    extra_usage: { is_enabled: true, monthly_limit: 2000, used_credits: 500, decimal_places: 2, currency: 'USD' },
});
assert.equal(legacyUsage.fiveHour.utilization, 32);
assert.equal(legacyUsage.fiveHour.resetsAt, '2026-12-09T11:00:00.000Z');
assert.equal(legacyUsage.sevenDay.utilization, 91);
assert.equal(legacyUsage.windows.find(w => w.id === 'weekly-opus').utilization, 12.5);
const extraWindow = legacyUsage.windows.find(w => w.id === 'extra');
assert.equal(extraWindow.used, 5);
assert.equal(extraWindow.limit, 20);
assert.equal(extraWindow.utilization, 25);
const modernUsage = parseClaudeOAuthUsage({
    limits: [
        { kind: 'session', percent: 10, resets_at: '2026-12-09T11:00:00.000Z' },
        { kind: 'weekly_all', percent: 20, resets_at: '2026-12-16T08:00:00.000Z' },
        { kind: 'weekly_scoped', percent: 55, resets_at: '2026-12-16T08:00:00.000Z', scope: { model: { display_name: 'Claude Opus 4.6' } } },
    ],
});
assert.equal(modernUsage.fiveHour.utilization, 10);
assert.equal(modernUsage.sevenDay.utilization, 20);
assert.equal(modernUsage.windows.find(w => w.id === 'weekly-claude-opus-4-6').utilization, 55);
const emptyUsage = parseClaudeOAuthUsage({});
assert.equal(emptyUsage.fiveHour, null);
assert.equal(emptyUsage.sevenDay, null);
assert.deepEqual(emptyUsage.windows, []);
const clampedUsage = parseClaudeOAuthUsage({ five_hour: { utilization: 130, resets_at: 'not-a-date' } });
assert.equal(clampedUsage.fiveHour.utilization, 100);
assert.equal(clampedUsage.fiveHour.resetsAt, null);
console.log('✓ 用量解析（旧式窗口 / limits 回退 / scoped / extra / 钳制）');

// 4d) 缓存设置归一化
assert.deepEqual(normalizeCacheSettings(null), { promptCacheEnabled: true, promptCacheTtl: '1h' });
assert.deepEqual(normalizeCacheSettings({ promptCacheEnabled: false, promptCacheTtl: '5m' }), { promptCacheEnabled: false, promptCacheTtl: '5m' });
assert.deepEqual(normalizeCacheSettings({ promptCacheEnabled: 'yes', promptCacheTtl: '2h' }), { promptCacheEnabled: true, promptCacheTtl: '1h' });
console.log('✓ 缓存设置归一化');

// 4b) OpenAI 兼容层翻译：system 抽出 / tool_calls 与 tool 结果 / 图片 / cache_control / tools / 用量映射
{
    const translated = openAiToAnthropicBody({
        model: 'claude-opus-4-6', max_tokens: 100, temperature: 0.5, stop: '停',
        messages: [
            { role: 'system', content: '你是小克' },
            { role: 'user', content: [{ type: 'text', text: '看图', cache_control: { type: 'ephemeral' } }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] },
            { role: 'assistant', content: '我来查', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"北京"}' } }] },
            { role: 'tool', tool_call_id: 'call_1', content: '晴' },
            { role: 'user', content: '谢谢' },
        ],
        tools: [{ type: 'function', function: { name: 'get_weather', description: '查天气', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }],
        tool_choice: { type: 'function', function: { name: 'get_weather' } },
    });
    assert.equal(translated.system, '你是小克');
    assert.deepEqual(translated.stop_sequences, ['停']);
    const userBlocks = translated.messages[0].content;
    assert.equal(userBlocks[0].cache_control.type, 'ephemeral'); // part 上的缓存断点保留
    assert.deepEqual(userBlocks[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } });
    const assistantBlocks = translated.messages[1].content;
    assert.deepEqual(assistantBlocks.find(b => b.type === 'tool_use'), { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: '北京' } });
    // tool 结果与后续 user 消息合并成一条 user（角色交替）
    const lastUser = translated.messages[2];
    assert.equal(lastUser.role, 'user');
    assert.equal(lastUser.content[0].type, 'tool_result');
    assert.equal(lastUser.content[0].tool_use_id, 'call_1');
    assert.deepEqual(translated.tools, [{ name: 'get_weather', description: '查天气', input_schema: { type: 'object', properties: { city: { type: 'string' } } } }]);
    assert.deepEqual(translated.tool_choice, { type: 'tool', name: 'get_weather' });

    const usage = openAiUsage({ input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 25 });
    assert.equal(usage.prompt_tokens, 150);
    assert.equal(usage.prompt_tokens_details.cached_tokens, 40);
    assert.equal(usage.completion_tokens, 25);
    assert.equal(usage.total_tokens, 175);

    const completion = anthropicToOpenAiResponse({
        id: 'msg_x', model: 'claude-opus-4-6', stop_reason: 'tool_use',
        content: [{ type: 'text', text: '好' }, { type: 'tool_use', id: 'toolu_1', name: '_get_weather', input: { city: '上海' } }],
        usage: { input_tokens: 10, output_tokens: 5 },
    });
    assert.equal(completion.object, 'chat.completion');
    assert.equal(completion.choices[0].message.content, '好');
    assert.equal(completion.choices[0].finish_reason, 'tool_calls');
    assert.equal(completion.choices[0].message.tool_calls[0].function.name, 'get_weather'); // _ 前缀已解码
    assert.equal(completion.choices[0].message.tool_calls[0].function.arguments, '{"city":"上海"}');

    // 流式转换：Anthropic SSE → OpenAI chunk（含 usage 尾块与 [DONE]）
    const converter = new AnthropicSseToOpenAi({ includeUsage: true });
    const sseIn = [
        'event: message_start', 'data: {"type":"message_start","message":{"id":"msg_1","model":"claude-opus-4-6","usage":{"input_tokens":10,"cache_read_input_tokens":4,"output_tokens":1}}}', '',
        'event: content_block_delta', 'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}', '',
        'event: message_delta', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}', '',
        'event: message_stop', 'data: {"type":"message_stop"}', '',
    ].join('\n');
    const chunksOut = [];
    await new Promise((resolve, reject) => {
        converter.on('data', c => chunksOut.push(c.toString()));
        converter.on('end', resolve);
        converter.on('error', reject);
        converter.end(sseIn);
    });
    const sseOut = chunksOut.join('');
    assert.ok(sseOut.includes('"delta":{"role":"assistant","content":""}'));
    assert.ok(sseOut.includes('"delta":{"content":"你好"}'));
    assert.ok(sseOut.includes('"finish_reason":"stop"'));
    assert.ok(sseOut.includes('"cached_tokens":4'));
    assert.ok(sseOut.trimEnd().endsWith('data: [DONE]'));
    console.log('✓ OpenAI 兼容层（入参翻译 / usage 映射 / 响应与流式转换）');
}

// 5) 服务冒烟：未登录路径（不调 Anthropic）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovo-oauth-test-'));
const server = createOAuthServer({
    panelToken: 'test-panel-token',
    allowedOrigins: ['https://example.github.io'],
    proxyUrl: 'http://127.0.0.1:18799',
    store: new CredentialStore(path.join(dir, 'credentials.json')),
    settingsStore: new SettingsStore(path.join(dir, 'settings.json')),
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const auth = { Authorization: 'Bearer test-panel-token' };
try {
    let res = await fetch(`${base}/oauth/status`);
    assert.equal(res.status, 401);
    res = await fetch(`${base}/oauth/status`, { headers: auth });
    assert.deepEqual(await res.json(), { loggedIn: false });
    res = await fetch(`${base}/oauth/start`, { method: 'POST', headers: { ...auth, Origin: 'https://example.github.io' } });
    assert.equal(res.status, 200);
    const { url } = await res.json();
    const authorize = new URL(url);
    assert.equal(authorize.origin + authorize.pathname, 'https://claude.ai/oauth/authorize');
    assert.equal(authorize.searchParams.get('client_id'), '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
    assert.equal(authorize.searchParams.get('response_type'), 'code');
    assert.equal(authorize.searchParams.get('redirect_uri'), 'http://localhost:54545/callback');
    assert.equal(authorize.searchParams.get('scope'), 'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('code_challenge').length, 43);
    assert.equal(authorize.searchParams.get('state').length, 32);
    assert.equal(authorize.searchParams.get('code'), 'true');
    res = await fetch(`${base}/v1/messages`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 401);
    assert.ok((await res.text()).includes('尚未登录'));
    res = await fetch(`${base}/v1/messages/count_tokens`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 401);
    assert.ok((await res.text()).includes('尚未登录'));
    res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.type, 'authentication_error');
    res = await fetch(`${base}/oauth/start`, { method: 'POST', headers: { ...auth, Origin: 'https://evil.example' } });
    assert.equal(res.status, 403);
    res = await fetch(`${base}/oauth/usage`, { headers: auth });
    assert.equal(res.status, 401);
    assert.ok((await res.json()).error.includes('尚未登录'));
    res = await fetch(`${base}/oauth/cache-settings`, { headers: auth });
    assert.deepEqual(await res.json(), { promptCacheEnabled: true, promptCacheTtl: '1h' });
    res = await fetch(`${base}/oauth/cache-settings`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ promptCacheEnabled: false, promptCacheTtl: '5m' }),
    });
    assert.deepEqual(await res.json(), { promptCacheEnabled: false, promptCacheTtl: '5m' });
    res = await fetch(`${base}/oauth/cache-settings`, { headers: auth });
    assert.deepEqual(await res.json(), { promptCacheEnabled: false, promptCacheTtl: '5m' });
    assert.equal(fs.statSync(path.join(dir, 'settings.json')).mode & 0o777, 0o600);
    res = await fetch(`${base}/oauth/cache-settings`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ promptCacheEnabled: 'yes', promptCacheTtl: '2h' }),
    });
    assert.equal(res.status, 400);
    res = await fetch(`${base}/oauth/logout`, { method: 'POST', headers: auth });
    assert.deepEqual(await res.json(), { ok: true });
    console.log('✓ 服务冒烟（start 参数 / 未登录 401 / CORS / logout / 用量未登录 / 缓存设置读写）');
} finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
}
console.log('全部自测通过');
