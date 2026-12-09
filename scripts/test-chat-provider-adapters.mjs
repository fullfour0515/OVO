import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const context = vm.createContext({
    console, TextDecoder, Blob, FormData, Response, DataView, Uint8Array,
    window: {}, db: {}, document: {}, getRandomValue: value => value,
    normalizeMessagesForProvider: messages => messages, showErrorModal: () => {},
    pad: value => value, formatTimeGap: () => '', getLocalTimeInTimezone: () => '',
    filterHistoryForAI: value => value, showToast: () => {}, showAppConfirmDialog: async () => true,
    writeOvoPngMetadata: value => value, readOvoPngMetadata: () => null
});
vm.runInContext(fs.readFileSync(path.join(root, 'js/core/api-and-image-utils.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(root, 'js/modules/chat-ai/request-and-stream.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(root, 'js/modules/chat-ai/response-and-control.js'), 'utf8'), context);

{
    const namedSticker = [
        { type: 'text', text: '[蜜蜜发送的表情包：无语]' },
        { type: 'sticker', data: 'data:image/png;base64,QUJD' }
    ];
    const withoutDescription = context.collapseStickerPartsForAI(namedSticker);
    assert.deepEqual(Array.from(withoutDescription, part => part.text), ['[蜜蜜发送的表情包：无语]']);
    assert.equal(namedSticker.length, 2);

    const withDescription = context.collapseStickerPartsForAI([
        namedSticker[0], { ...namedSticker[1], description: '翻白眼' }
    ]);
    assert.deepEqual(Array.from(withDescription, part => part.text), [
        '[蜜蜜发送的表情包：无语]（同一张表情包的画面：翻白眼）'
    ]);
    assert.equal(namedSticker[0].text, '[蜜蜜发送的表情包：无语]');

    const legacy = context.collapseStickerPartsForAI([{ type: 'sticker', description: '翻白眼' }]);
    assert.deepEqual(Array.from(legacy, part => part.text), ['[一个表情包，画面：翻白眼]']);
}

{
    const prepared = context.prepareAiProviderRequest({
        url: 'https://api.anthropic.test', key: 'secret', model: 'claude-3-7-sonnet', apiProtocol: 'anthropic', provider: 'claude'
    }, {
        model: 'claude-3-7-sonnet', messages: [{ role: 'user', content: [
            { type: 'text', text: '看图' },
            { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }
        ] }], __ovoThinking: { enabled: true, effort: 'low' }
    }, { 'Content-Type': 'application/json', Authorization: 'Bearer secret' }, 'https://wrong.test/v1/chat/completions', false);
    assert.equal(prepared.endpoint, 'https://api.anthropic.test/v1/messages');
    assert.equal(prepared.body.messages[0].content[1].source.media_type, 'image/jpeg');
    assert.equal(prepared.body.messages[0].content[1].source.data, 'QUJD');
    assert.equal(prepared.body.thinking.type, 'enabled');
    assert.equal(prepared.body.thinking.budget_tokens, 1024); // 档位已对齐 Kelivo budget 方言（低=1024，全 Anthropic 模型同一阶梯）
    assert.equal(prepared.headers.Authorization, undefined);
    assert.equal(prepared.headers['x-api-key'], 'secret');
}

{
    const prepared = context.prepareAiProviderRequest({
        url: 'https://generativelanguage.googleapis.com', key: 'secret', model: 'gemini-3-flash-preview', apiProtocol: 'gemini', provider: 'gemini'
    }, {
        messages: [{ role: 'user', content: [
            { type: 'text', text: '看图' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }
        ] }], __ovoThinking: { enabled: true, effort: 'low' }
    }, { 'Content-Type': 'application/json' }, '', false);
    assert.equal(prepared.body.contents[0].parts[1].inlineData.mimeType, 'image/png');
    assert.equal(prepared.body.generationConfig.thinkingConfig.thinkingLevel, 'low');
    const extracted = context.extractAiProviderResponse({ candidates: [{ content: { parts: [
        { thought: true, text: '内部思考' }, { text: '最终' }, { text: '回复' }
    ] } }] }, 'gemini');
    assert.equal(extracted.reasoning, '内部思考');
    assert.equal(extracted.content, '最终回复');
}

{
    const settings = {
        url: 'https://generativelanguage.googleapis.com', key: 'secret', model: 'gemini-3.7-flash', apiProtocol: 'gemini', provider: 'gemini'
    };
    const lowest = context.prepareAiProviderRequest(settings, {
        messages: [{ role: 'user', content: '直接回答' }],
        __ovoThinking: { enabled: false, incompatible: 'lowest' }
    }, { 'Content-Type': 'application/json' }, '', false);
    assert.equal(lowest.body.generationConfig.thinkingConfig.thinkingLevel, 'low');

    const providerDefault = context.prepareAiProviderRequest(settings, {
        messages: [{ role: 'user', content: '直接回答' }],
        __ovoThinking: { enabled: false, incompatible: 'provider_default' }
    }, { 'Content-Type': 'application/json' }, '', false);
    assert.equal(providerDefault.body.generationConfig.thinkingConfig, undefined);

    const automatic = context.prepareAiProviderRequest(settings, {
        messages: [{ role: 'user', content: '自行决定' }],
        __ovoThinking: { enabled: true, effort: 'auto', incompatible: 'error' }
    }, { 'Content-Type': 'application/json' }, '', false);
    assert.equal(automatic.body.generationConfig.thinkingConfig, undefined);

    assert.throws(() => context.prepareAiProviderRequest(settings, {
        messages: [{ role: 'user', content: '最低思考' }],
        __ovoThinking: { enabled: true, effort: 'minimal', incompatible: 'error' }
    }, { 'Content-Type': 'application/json' }, '', false), /不支持思考等级/);
}

{
    // 推理方言：四个 Anthropic 方言 × 多档，形状逐项对 Kelivo reasoning_dialects.dart 的 writer
    const anthropicSettings = {
        url: 'https://api.anthropic.test', key: 'secret', model: 'claude-opus-4-6', apiProtocol: 'anthropic', provider: 'claude'
    };
    const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    const ask = thinking => context.prepareAiProviderRequest(anthropicSettings, {
        model: 'claude-opus-4-6', messages: [{ role: 'user', content: '你好' }], __ovoThinking: thinking
    }, { 'Content-Type': 'application/json' }, '', false).body;

    // Anthropic budget（默认方言）：显式档位走阶梯 budget；没传 dialect 与显式传 budget 同形
    const budgetLow = ask({ enabled: true, effort: 'low', dialect: 'anthropicBudget' });
    assert.deepEqual(plain(budgetLow.thinking), { type: 'enabled', budget_tokens: 1024 });
    assert.equal(budgetLow.output_config, undefined);
    const budgetMax = ask({ enabled: true, effort: 'max' });
    assert.deepEqual(plain(budgetMax.thinking), { type: 'enabled', budget_tokens: 32000 });
    assert.ok(budgetMax.max_tokens >= 32000 + 1024);
    const budgetMinimal = ask({ enabled: true, effort: 'minimal', dialect: 'anthropicBudget' });
    assert.deepEqual(plain(budgetMinimal.thinking), { type: 'enabled', budget_tokens: 1024 }); // 512 钳到 1024 下限
    const budgetAuto = ask({ enabled: true, effort: 'auto', dialect: 'anthropicBudget' });
    assert.equal(budgetAuto.thinking, undefined);
    assert.equal(budgetAuto.output_config, undefined);

    // Anthropic adaptive effort：adaptive + summarized；显式档位带 output_config.effort=档位名
    const adaptiveHigh = ask({ enabled: true, effort: 'high', dialect: 'anthropicAdaptiveEffort' });
    assert.deepEqual(plain(adaptiveHigh.thinking), { type: 'adaptive', display: 'summarized' });
    assert.deepEqual(plain(adaptiveHigh.output_config), { effort: 'high' });
    const adaptiveMax = ask({ enabled: true, effort: 'max', dialect: 'anthropicAdaptiveEffort' });
    assert.deepEqual(plain(adaptiveMax.thinking), { type: 'adaptive', display: 'summarized' });
    assert.deepEqual(plain(adaptiveMax.output_config), { effort: 'max' });
    const adaptiveAuto = ask({ enabled: true, effort: 'auto', dialect: 'anthropicAdaptiveEffort' });
    assert.deepEqual(plain(adaptiveAuto.thinking), { type: 'adaptive', display: 'summarized' }); // auto 只落表面标记
    assert.equal(adaptiveAuto.output_config, undefined);

    // Anthropic adaptive / between_tools：显式档位与 adaptive 同形
    const betweenLow = ask({ enabled: true, effort: 'low', dialect: 'anthropicBetweenTools' });
    assert.deepEqual(plain(betweenLow.thinking), { type: 'adaptive', display: 'summarized' });
    assert.deepEqual(plain(betweenLow.output_config), { effort: 'low' });
    const betweenXhigh = ask({ enabled: true, effort: 'xhigh', dialect: 'anthropicBetweenTools' });
    assert.deepEqual(plain(betweenXhigh.thinking), { type: 'adaptive', display: 'summarized' });
    assert.deepEqual(plain(betweenXhigh.output_config), { effort: 'xhigh' });

    // Anthropic effort：thinking={type:'enabled'} 不带 budget_tokens + output_config.effort
    const effortMedium = ask({ enabled: true, effort: 'medium', dialect: 'anthropicEffort' });
    assert.deepEqual(plain(effortMedium.thinking), { type: 'enabled' });
    assert.deepEqual(plain(effortMedium.output_config), { effort: 'medium' });
    const effortMinimal = ask({ enabled: true, effort: 'minimal', dialect: 'anthropicEffort' });
    assert.deepEqual(plain(effortMinimal.thinking), { type: 'enabled' });
    assert.deepEqual(plain(effortMinimal.output_config), { effort: 'minimal' });
    const effortAuto = ask({ enabled: true, effort: 'auto', dialect: 'anthropicEffort' });
    assert.equal(effortAuto.thinking, undefined);
    assert.equal(effortAuto.output_config, undefined);

    // 「无」：任何档位都不发思考参数；关闭时任何方言都不发（OVO 压制语义）
    const noneMax = ask({ enabled: true, effort: 'max', dialect: 'none' });
    assert.equal(noneMax.thinking, undefined);
    assert.equal(noneMax.output_config, undefined);
    const disabledAdaptive = ask({ enabled: false, effort: 'max', dialect: 'anthropicAdaptiveEffort' });
    assert.equal(disabledAdaptive.thinking, undefined);
    assert.equal(disabledAdaptive.output_config, undefined);
}

{
    // 其他协议的方言落点：Gemini budget / OpenAI effort / OpenRouter / Qwen；默认行为不许变
    const geminiSettings = {
        url: 'https://generativelanguage.googleapis.com', key: 'secret', model: 'gemini-2.5-flash', apiProtocol: 'gemini', provider: 'gemini'
    };
    const askGemini = thinking => context.prepareAiProviderRequest(geminiSettings, {
        messages: [{ role: 'user', content: '你好' }], __ovoThinking: thinking
    }, { 'Content-Type': 'application/json' }, '', false).body;
    // Kelivo _writeGeminiBudget：阶梯原值（不钳 1024），带 includeThoughts
    const plainG = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    assert.deepEqual(plainG(askGemini({ enabled: true, effort: 'high', dialect: 'geminiThinkingBudget' }).generationConfig.thinkingConfig),
        { includeThoughts: true, thinkingBudget: 8192 });
    assert.deepEqual(plainG(askGemini({ enabled: true, effort: 'auto', dialect: 'geminiThinkingBudget' }).generationConfig.thinkingConfig),
        { includeThoughts: true });
    assert.deepEqual(plainG(askGemini({ enabled: false, effort: 'high', dialect: 'geminiThinkingBudget' }).generationConfig.thinkingConfig),
        { includeThoughts: false, thinkingBudget: 0 });
    assert.equal(askGemini({ enabled: true, effort: 'max', dialect: 'none' }).generationConfig.thinkingConfig, undefined);
    // 默认方言下 Gemini 2.x 旧路径不变（旧 budget 表）
    assert.deepEqual(plainG(askGemini({ enabled: true, effort: 'max' }).generationConfig.thinkingConfig),
        { thinkingBudget: 16384, includeThoughts: true });

    const openaiSettings = { url: 'https://api.openai.test', key: 'secret', model: 'gpt-test', provider: 'newapi' };
    const askOpenAi = thinking => context.prepareAiProviderRequest(openaiSettings, {
        model: 'gpt-test', messages: [{ role: 'user', content: '你好' }], __ovoThinking: thinking
    }, { 'Content-Type': 'application/json' }, '', false).body;
    assert.equal(askOpenAi({ enabled: true, effort: 'high', dialect: 'openaiReasoningEffort' }).reasoning_effort, 'high');
    assert.equal(askOpenAi({ enabled: true, effort: 'high' }).reasoning_effort, 'high'); // 默认行为不变
    const orBody = askOpenAi({ enabled: true, effort: 'low', dialect: 'openrouterReasoning' });
    assert.deepEqual(plainG(orBody.reasoning), { effort: 'low' });
    assert.equal(orBody.reasoning_effort, undefined);
    const qwenBody = askOpenAi({ enabled: true, effort: 'medium', dialect: 'qwenEnableThinking' });
    assert.equal(qwenBody.enable_thinking, true);
    assert.equal(qwenBody.thinking_budget, 4096);
    const noneBody = askOpenAi({ enabled: true, effort: 'max', dialect: 'none' });
    assert.equal(noneBody.reasoning_effort, undefined);
    assert.equal(noneBody.reasoning, undefined);
}

{
    const extracted = context.extractAiProviderResponse({ choices: [{ message: { content: '回答', reasoning_content: '推理' } }] }, 'deepseek');
    assert.equal(extracted.content, '回答');
    assert.equal(extracted.reasoning, '推理');
}

{
    const thinkingDelta = context.extractAiProviderResponse({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '内部思考' } }, 'anthropic', true);
    const textDelta = context.extractAiProviderResponse({ type: 'content_block_delta', delta: { type: 'text_delta', text: '回答' } }, 'anthropic', true);
    assert.equal(thinkingDelta.reasoning, '内部思考');
    assert.equal(thinkingDelta.content, '');
    assert.equal(textDelta.content, '回答');
    const compatible = context.extractAiProviderResponse({ choices: [{ message: { content: '回答', reasoning_details: [{ type: 'reasoning.text', text: '兼容推理' }] } }] }, 'newapi');
    assert.equal(compatible.reasoning, '兼容推理');
    const compatibleDelta = context.extractAiProviderResponse({ choices: [{ delta: { reasoning_content: '流式推理' } }] }, 'deepseek', true);
    assert.equal(compatibleDelta.reasoning, '流式推理');
}

{
    const extracted = context.extractThinkingBlocks('<thinking>原生思考</thinking>\n<think>预设思考</think>\n[角色的消息：回答]');
    assert.equal(extracted.thinking, '<thinking>原生思考\n\n预设思考</thinking>');
    assert.equal(extracted.content.trim(), '[角色的消息：回答]');
    assert.equal(context.restoreMissingThinkingStart('预设思考</think>\n回答', true, {}), '<think>预设思考</think>\n回答');
    assert.equal(context.restoreMissingThinkingStart('<thinking>已有标签</thinking>\n回答', true, {}), '<thinking>已有标签</thinking>\n回答');
    assert.equal(context.restoreMissingThinkingStart('自定义思考</analysis>回答', true, { _cotTagStart: '<analysis>', _cotTagEnd: '</analysis>' }), '<analysis>自定义思考</analysis>回答');
    const hybrid = context.extractThinkingBlocks('<thinking>原生思考</thinking>\n' + context.restoreMissingThinkingStart('预设思考</think>\n回答', true, {}));
    assert.equal(hybrid.thinking, '<thinking>原生思考\n\n预设思考</thinking>');
    assert.equal(hybrid.content.trim(), '回答');
}

{
    context.db.cotSettings = { enabled: true };
    const events = [
        { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '流式思考' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '回答' } }
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
    const full = await context.processStream(new Response(events), {}, 'anthropic', 'chat-1', 'private');
    assert.equal(full, '<thinking>流式思考</thinking>\n回答');
}

{
    const ids = context.getLatestConversationTurnIds([
        { id: 'a1', role: 'user' }, { id: 'b1', role: 'assistant' },
        { id: 'a2-1', role: 'user' }, { id: 'a2-2', role: 'user' }
    ]);
    assert.deepEqual(Array.from(ids), ['a2-1', 'a2-2']);
    const protectedTurn = context.protectLatestConversationTurn([
        { role: 'system', content: 'system' },
        { role: 'user', content: 'A1', __ovoMessageId: 'a1' },
        { role: 'assistant', content: 'B1', __ovoMessageId: 'b1' },
        { role: 'user', content: 'A2.1', __ovoMessageId: 'a2-1' },
        { role: 'user', content: 'A2.2', __ovoMessageId: 'a2-2' },
        { role: 'user', content: 'CoT trigger' },
        { role: 'assistant', content: 'prefill' }
    ], ids);
    assert.deepEqual(Array.from(protectedTurn.messages, message => message.content), ['system', 'A1', 'B1', 'CoT trigger', 'A2.1', 'A2.2', 'prefill']);

    const prepared = context.prepareAiProviderRequest({
        url: 'https://api.anthropic.test', key: 'secret', model: 'claude-test', apiProtocol: 'anthropic', provider: 'claude'
    }, { model: 'claude-test', messages: protectedTurn.messages }, { Authorization: 'Bearer secret' }, '', false);
    const check = context.validateAndStripLatestTurnProtection(prepared.body, prepared.protocol, ids);
    assert.equal(check.valid, true);
    assert.equal(JSON.stringify(prepared.body).includes('__ovoMessage'), false);

    const overwritten = context.prepareAiProviderRequest({
        url: 'https://proxy.test', key: 'secret', model: 'model', provider: 'newapi', customBody: { messages: [{ role: 'user', content: 'stale' }] }
    }, { model: 'model', messages: protectedTurn.messages }, { Authorization: 'Bearer secret' }, '', false);
    const failedCheck = context.validateAndStripLatestTurnProtection(overwritten.body, overwritten.protocol, ids);
    assert.equal(failedCheck.valid, false);
    assert.deepEqual(Array.from(failedCheck.missingIds), ['a2-1', 'a2-2']);
}

console.log('Chat provider adapter tests passed: provider conversion, reasoning, and latest-turn protection.');
