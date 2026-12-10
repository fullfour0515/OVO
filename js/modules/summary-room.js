// 总结间：单独开出去的一个对话框，专门做总结。
// 拼接只有：人设 + 勾选的世界书 + 一条气泡格式规则（系统）→ 最近上下文（从起点起）→ 总结规则（最后一条）。
// 不挂工具、不挂任何功能说明。思考可见、token 可见、可以 reroll、可以翻版本。
(function () {
    'use strict';

    const SCREEN_ID = 'summary-room-screen';
    const DEFAULT_RULES = [
        '先停一下，不用回我上面的话。',
        '请用你自己的第一人称，把上面这段对话总结成一份记忆，留给以后的你看。',
        '1. 按时间顺序写清楚发生了什么、我们聊了什么、做了什么决定。',
        '2. 写下当时我的状态和情绪，还有你的。',
        '3. 真正重要的话保留原话，用引号标出来；平淡的部分不要摘录。',
        '4. 只写真实发生过的事，不要编，不要升华。'
    ].join('\n');

    let generating = null;

    const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const escRe = value => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fmt = n => n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(n);

    function currentChar() {
        if (typeof currentChatType !== 'undefined' && currentChatType !== 'private') return null;
        return (db.characters || []).find(c => c.id === currentChatId) || null;
    }

    function room(chat) {
        if (!chat.summaryRoom || typeof chat.summaryRoom !== 'object') chat.summaryRoom = {};
        const r = chat.summaryRoom;
        if (typeof r.rules !== 'string') r.rules = DEFAULT_RULES;
        if (!Array.isArray(r.excludedBooks)) r.excludedBooks = [];
        if (!Array.isArray(r.versions)) r.versions = [];
        if (typeof r.thinking !== 'boolean') r.thinking = true;
        if (!Number.isInteger(r.index) || r.index < 0 || r.index >= r.versions.length) r.index = Math.max(0, r.versions.length - 1);
        return r;
    }

    function worldBookEntries(chat) {
        const data = typeof getActiveWorldBooksContents === 'function' ? getActiveWorldBooksContents(chat) : null;
        const order = { before: 0, middle: 1, after: 2 };
        const byRank = typeof worldBookCompareByRank === 'function' ? worldBookCompareByRank() : null;
        return (data && Array.isArray(data.entries) ? data.entries : []).slice().sort((a, b) => {
            const pa = order[a.position] ?? 1, pb = order[b.position] ?? 1;
            if (pa !== pb) return pa - pb;
            if (byRank) return byRank(a, b);
            const wa = (db.worldBooks || []).find(w => w.id === a.id)?.weight ?? 100;
            const wb = (db.worldBooks || []).find(w => w.id === b.id)?.weight ?? 100;
            return wa - wb;
        });
    }

    function contextInfo(chat) {
        const history = typeof getChatRequestHistory === 'function' ? getChatRequestHistory(chat, 'private') : [];
        const fromStart = !!window.OvoCacheMode && window.OvoCacheMode.contextStartIndex(chat) >= 0;
        return { history, fromStart };
    }

    function systemPrompt(chat, r) {
        const parts = [];
        const persona = typeof getEffectivePersona === 'function' ? getEffectivePersona(chat) : (chat.persona || '');
        if (persona) parts.push(`【你的人设】\n${persona}`);
        if (chat.myPersona) parts.push(`【${chat.myName || '我'}的人设】\n${chat.myPersona}`);
        const books = worldBookEntries(chat).filter(entry => !r.excludedBooks.includes(entry.id) && entry.content);
        if (books.length) parts.push(`【世界书】\n${books.map(entry => entry.content).join('\n\n')}`);
        parts.push(`【输出格式】\n把整份总结放进一个气泡里输出，只用这一种格式，不要拆成多个：[${chat.realName}的消息：{消息内容}]\n气泡里可以分段换行。`);
        return parts.join('\n\n');
    }

    function thinkingConfig(chat, r) {
        if (!r.thinking) return { enabled: false };
        const policy = db.cotSettings?.modePolicies?.chat;
        const charCot = chat.cotSettings?.enabled ? chat.cotSettings : null;
        const cotEnabled = charCot ? charCot.chatEnabled : db.cotSettings?.enabled;
        const dialect = typeof normalizeNativeDialect === 'function' ? normalizeNativeDialect(policy?.nativeDialect) : 'anthropicBudget';
        const effort = policy?.nativeEffort || 'auto';
        const native = cotEnabled && (policy?.runMode === 'native' || policy?.runMode === 'native_preset');
        // 聊天里开着原生思考就照搬；没开或者是「预算 + 自动」（等于不思考）就用自适应思考
        if (native && !(effort === 'auto' && (dialect === 'anthropicBudget' || dialect === 'anthropicEffort'))) return { enabled: true, effort, dialect };
        return { enabled: true, effort: 'auto', dialect: 'anthropicAdaptiveEffort' };
    }

    function readUsage(payload) {
        const u = payload?.usage || payload?.usageMetadata || {};
        if (u.input_tokens != null) {
            const input = Number(u.input_tokens) || 0, read = Number(u.cache_read_input_tokens) || 0, write = Number(u.cache_creation_input_tokens) || 0;
            return { input, read, write, output: Number(u.output_tokens) || 0, context: input + read + write };
        }
        if (u.prompt_tokens != null) {
            const total = Number(u.prompt_tokens) || 0;
            const read = Number(u.prompt_tokens_details?.cached_tokens || u.cache_read_input_tokens) || 0;
            const write = Number(u.cache_creation_input_tokens) || 0;
            return { input: Math.max(0, total - read - write), read, write, output: Number(u.completion_tokens) || 0, context: total };
        }
        if (u.promptTokenCount != null) {
            const total = Number(u.promptTokenCount) || 0, read = Number(u.cachedContentTokenCount) || 0;
            return { input: total - read, read, write: 0, output: (Number(u.candidatesTokenCount) || 0) + (Number(u.thoughtsTokenCount) || 0), context: total };
        }
        return null;
    }

    function parseBubbles(text, chat) {
        const clean = String(text || '').trim();
        const own = new RegExp(`\\[${escRe(chat.realName)}的消息[：:]([\\s\\S]*?)\\](?=\\s*(?:\\[|$))`, 'g');
        const any = /\[[^\[\]：:]{1,30}的消息[：:]([\s\S]*?)\](?=\s*(?:\[|$))/g;
        let bubbles = [...clean.matchAll(own)].map(m => m[1].trim()).filter(Boolean);
        if (!bubbles.length) bubbles = [...clean.matchAll(any)].map(m => m[1].trim()).filter(Boolean);
        if (!bubbles.length && clean) bubbles = [clean];
        return bubbles;
    }

    function splitThinking(text) {
        let reasoning = '';
        const content = String(text || '').replace(/<(thinking|think)>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => { reasoning += `${inner.trim()}\n`; return ''; });
        return { content: content.trim(), reasoning: reasoning.trim() };
    }

    async function generate(chat) {
        if (generating) return;
        const r = room(chat);
        const apiBase = db.apiSettings || {};
        const apiConfig = typeof getApiConfigForFeature === 'function' ? getApiConfigForFeature('chat', apiBase, chat) : apiBase;
        if (typeof isApiConfigReady === 'function' ? !isApiConfigReady(apiConfig) : !(apiConfig.url && apiConfig.model)) { showToast('请先配置聊天 API'); return; }
        const { history } = contextInfo(chat);
        if (!history.length) { showToast('上下文里还没有消息'); return; }

        const controller = new AbortController();
        generating = { chatId: chat.id, controller, startedAt: Date.now() };
        render();
        const tick = setInterval(() => {
            const el = document.querySelector(`#${SCREEN_ID} .sr-waiting-time`);
            if (el && generating) el.textContent = `${Math.round((Date.now() - generating.startedAt) / 1000)}s`;
        }, 1000);
        try {
            if (typeof inlineStickerImagesForAI === 'function') await inlineStickerImagesForAI(history);
            const historyMessages = serializeChatHistoryMessages(chat, 'private', history, apiConfig, {}, false);
            const messages = [
                { role: 'system', content: systemPrompt(chat, r) },
                ...historyMessages,
                { role: 'user', content: r.rules.trim() || DEFAULT_RULES }
            ];
            const body = { model: apiConfig.model, messages, stream: false, max_tokens: 16000, __ovoThinking: thinkingConfig(chat, r) };
            // 总结间固定不流式，整段拿回来再拆气泡
            const requestConfig = { ...apiConfig, streamEnabled: false };
            const prepared = prepareAiProviderRequest(requestConfig, body, getApiConfigHeaders(requestConfig), getApiConfigEndpoint(requestConfig, false), false);
            const send = typeof fetchRetryingStaleConnection === 'function' ? fetchRetryingStaleConnection : fetch;
            const response = await send(prepared.endpoint, { method: 'POST', headers: prepared.headers, body: JSON.stringify(prepared.body), signal: controller.signal });
            if (!response.ok) throw new Error(`总结失败：${response.status} ${(await response.text()).slice(0, 300)}`);
            const payload = await response.json();
            const protocol = prepared.protocol === 'anthropic' ? 'anthropic' : prepared.protocol === 'gemini' ? 'gemini' : 'openai';
            const extracted = extractAiProviderResponse(payload, protocol) || {};
            const split = splitThinking(extracted.content);
            const reasoning = [extracted.reasoning, split.reasoning].filter(Boolean).join('\n\n').trim();
            if (!split.content) throw new Error('模型没有返回正文');
            r.versions.push({
                id: `sr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                at: Date.now(),
                model: apiConfig.model || '',
                content: split.content,
                reasoning,
                usage: readUsage(payload),
                seconds: Math.round((Date.now() - generating.startedAt) / 1000),
                messageCount: history.length
            });
            r.index = r.versions.length - 1;
            await saveCharacter(chat.id);
        } catch (error) {
            if (error?.name !== 'AbortError') {
                console.error('[SummaryRoom]', error);
                showToast(error.message || String(error));
            }
        } finally {
            clearInterval(tick);
            generating = null;
            render();
        }
    }

    async function saveAsJournal(chat, version) {
        const bubbles = parseBubbles(version.content, chat);
        const d = new Date(version.at);
        if (!Array.isArray(chat.memoryJournals)) chat.memoryJournals = [];
        chat.memoryJournals.push({
            id: `journal_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
            range: { start: 0, end: 0 },
            title: `${d.getMonth() + 1}月${d.getDate()}日·总结间`,
            content: bubbles.join('\n\n'),
            createdAt: Date.now(),
            chatId: chat.id,
            chatType: 'private',
            isFavorited: false,
            fromSummaryRoom: true
        });
        version.savedToJournal = true;
        await saveCharacter(chat.id);
        showToast('已存进回忆日记');
        render();
    }

    function usageLine(u) {
        if (!u) return '';
        const hitBase = u.read + u.write + u.input;
        const pct = hitBase ? Math.round(u.read / hitBase * 100) : 0;
        return `上下文 ${fmt(u.context)} · 命中 ${fmt(u.read)}（${pct}%）${u.write ? ` · 写入 ${fmt(u.write)}` : ''} · 新输入 ${fmt(u.input)} · 输出 ${fmt(u.output)}`;
    }

    function render() {
        const screen = document.getElementById(SCREEN_ID);
        const chat = currentChar();
        if (!screen || !chat) return;
        const r = room(chat);
        const { history, fromStart } = contextInfo(chat);
        const books = worldBookEntries(chat);
        const busy = generating && generating.chatId === chat.id;
        const version = r.versions[r.index];
        const title = screen.querySelector('.title');
        if (title) title.textContent = '总结间';

        const setup = `
            <details class="sr-card sr-setup" ${r.versions.length ? '' : 'open'}>
                <summary>拼接设置 <span class="sr-muted">人设 + ${books.length - books.filter(b => r.excludedBooks.includes(b.id)).length} 本世界书 + ${history.length} 条上下文 + 总结规则</span></summary>
                <div class="sr-row sr-muted">上下文：${fromStart ? `从起点起 ${history.length} 条` : `最近 ${history.length} 条（没设起点，按记忆条数）`}</div>
                <div class="sr-label">世界书（取消勾选就不挂）</div>
                <div class="sr-books">${books.length ? books.map(b => `
                    <label class="sr-book"><input type="checkbox" data-sr-book="${esc(b.id)}" ${r.excludedBooks.includes(b.id) ? '' : 'checked'}><span>${esc(b.name)}</span><em>${esc(b.origin)}·${esc(b.reason)}</em></label>`).join('') : '<div class="sr-muted">没有挂载的世界书</div>'}
                </div>
                <div class="sr-label">总结规则（最后一条发给他）<button type="button" class="sr-link" data-sr-reset-rules>恢复默认</button></div>
                <textarea class="sr-rules" data-sr-rules rows="7">${esc(r.rules)}</textarea>
                <div class="sr-row"><button type="button" class="btn btn-primary btn-small" data-sr-save-rules>保存总结规则</button></div>
                <label class="sr-toggle"><input type="checkbox" data-sr-thinking ${r.thinking ? 'checked' : ''}><span>思考</span></label>
            </details>`;

        let result = '';
        if (busy) {
            result = `<div class="sr-card sr-waiting"><div class="spinner"></div><span>他在总结… <b class="sr-waiting-time">0s</b></span></div>`;
        } else if (version) {
            const bubbles = parseBubbles(version.content, chat);
            result = `
                <div class="sr-card sr-result">
                    <div class="sr-pager">
                        <button type="button" data-sr-prev ${r.index <= 0 ? 'disabled' : ''}>‹</button>
                        <span>${r.index + 1} / ${r.versions.length}</span>
                        <button type="button" data-sr-next ${r.index >= r.versions.length - 1 ? 'disabled' : ''}>›</button>
                        <button type="button" class="sr-del" data-sr-delete title="删掉这一版">删</button>
                    </div>
                    ${version.reasoning ? `<details class="sr-thinking"><summary>思考过程</summary><div>${esc(version.reasoning)}</div></details>` : ''}
                    <div class="sr-bubbles"><div class="sr-bubble">${esc(bubbles.join('\n\n'))}</div></div>
                    <div class="sr-usage">${esc(usageLine(version.usage))}${version.seconds ? ` · ${version.seconds}s` : ''}${version.messageCount ? ` · 总结了 ${version.messageCount} 条` : ''}</div>
                    <div class="sr-actions">
                        <button type="button" class="btn btn-secondary btn-small" data-sr-copy>复制</button>
                        <button type="button" class="btn btn-secondary btn-small" data-sr-journal ${version.savedToJournal ? 'disabled' : ''}>${version.savedToJournal ? '已存进回忆日记' : '存进回忆日记'}</button>
                    </div>
                </div>`;
        }

        screen.querySelector('.sr-body').innerHTML = setup + result;
        const go = screen.querySelector('[data-sr-go]');
        go.textContent = busy ? '停止' : r.versions.length ? '重新总结（reroll）' : '总结';
        go.classList.toggle('sr-stop', !!busy);
        if (busy) { const el = screen.querySelector('.sr-waiting-time'); if (el) el.textContent = `${Math.round((Date.now() - generating.startedAt) / 1000)}s`; }
    }

    function ensureStyles() {
        if (document.getElementById('summary-room-style')) return;
        const style = document.createElement('style');
        style.id = 'summary-room-style';
        style.textContent = `
#${SCREEN_ID} .content { display:flex; flex-direction:column; padding:0; }
#${SCREEN_ID} .sr-body { flex:1; overflow-y:auto; padding:12px 14px 20px; -webkit-overflow-scrolling:touch; }
#${SCREEN_ID} .sr-card { background:rgba(255,255,255,.85); border:1px solid rgba(0,0,0,.06); border-radius:14px; padding:12px 14px; margin-bottom:12px; }
#${SCREEN_ID} .sr-setup summary { font-weight:600; cursor:pointer; }
#${SCREEN_ID} .sr-muted { color:#999; font-size:12px; font-weight:400; }
#${SCREEN_ID} .sr-row { margin:8px 0; }
#${SCREEN_ID} .sr-label { margin:12px 0 6px; font-size:13px; color:#555; display:flex; justify-content:space-between; align-items:center; }
#${SCREEN_ID} .sr-link { border:none; background:none; color:#7a8cc2; font-size:12px; padding:0; }
#${SCREEN_ID} .sr-books { display:flex; flex-direction:column; gap:6px; max-height:180px; overflow-y:auto; }
#${SCREEN_ID} .sr-book { display:flex; align-items:center; gap:8px; font-size:14px; }
#${SCREEN_ID} .sr-book em { margin-left:auto; color:#aaa; font-style:normal; font-size:11px; }
#${SCREEN_ID} .sr-rules { width:100%; box-sizing:border-box; border:1px solid #eee; border-radius:10px; padding:8px; font-size:14px; line-height:1.5; resize:vertical; }
#${SCREEN_ID} .sr-toggle { display:flex; align-items:center; gap:8px; margin-top:10px; font-size:14px; }
#${SCREEN_ID} .sr-waiting { display:flex; align-items:center; gap:10px; color:#777; }
#${SCREEN_ID} .sr-pager { display:flex; align-items:center; gap:10px; justify-content:center; margin-bottom:8px; color:#888; font-size:13px; }
#${SCREEN_ID} .sr-pager button { border:1px solid #e5e5e5; background:#fff; border-radius:8px; width:32px; height:28px; font-size:16px; }
#${SCREEN_ID} .sr-pager button:disabled { opacity:.35; }
#${SCREEN_ID} .sr-pager .sr-del { width:auto; padding:0 8px; font-size:12px; color:#c66; margin-left:6px; }
#${SCREEN_ID} .sr-thinking { margin-bottom:10px; font-size:13px; color:#888; }
#${SCREEN_ID} .sr-thinking summary { cursor:pointer; }
#${SCREEN_ID} .sr-thinking div { white-space:pre-wrap; margin-top:6px; padding:8px 10px; background:rgba(0,0,0,.03); border-radius:10px; max-height:320px; overflow-y:auto; }
#${SCREEN_ID} .sr-bubbles { display:flex; flex-direction:column; gap:8px; }
#${SCREEN_ID} .sr-bubble { align-self:flex-start; max-width:92%; white-space:pre-wrap; word-break:break-word; background:#f2f3f5; border-radius:16px; padding:9px 13px; font-size:15px; line-height:1.55; -webkit-user-select:text; user-select:text; }
#${SCREEN_ID} .sr-usage { margin-top:10px; font-size:11px; color:#999; }
#${SCREEN_ID} .sr-actions { display:flex; gap:8px; margin-top:10px; }
#${SCREEN_ID} .sr-footer { padding:10px 14px calc(10px + env(safe-area-inset-bottom)); border-top:1px solid rgba(0,0,0,.06); background:rgba(255,255,255,.9); }
#${SCREEN_ID} .sr-go { width:100%; border:none; border-radius:12px; padding:12px; font-size:16px; background:#333; color:#fff; }
#${SCREEN_ID} .sr-go.sr-stop { background:#c96a6a; }
`;
        document.head.appendChild(style);
    }

    function ensureScreen() {
        let screen = document.getElementById(SCREEN_ID);
        if (screen) return screen;
        const anchor = document.getElementById('memory-journal-screen');
        if (!anchor) return null;
        ensureStyles();
        screen = document.createElement('div');
        screen.id = SCREEN_ID;
        screen.className = 'screen';
        screen.innerHTML = `
            <header class="app-header">
                <button class="back-btn" data-target="memory-journal-screen">‹</button>
                <div class="title-container"><h1 class="title">总结间</h1></div>
                <div class="placeholder"></div>
            </header>
            <main class="content">
                <div class="sr-body"></div>
                <div class="sr-footer"><button type="button" class="sr-go" data-sr-go>总结</button></div>
            </main>`;
        anchor.parentNode.insertBefore(screen, anchor.nextSibling);

        screen.addEventListener('click', async event => {
            const chat = currentChar();
            if (!chat) return;
            const r = room(chat);
            const t = event.target;
            if (t.closest('[data-sr-go]')) {
                if (generating) { generating.controller.abort(); return; }
                await generate(chat);
            } else if (t.closest('[data-sr-prev]')) { r.index = Math.max(0, r.index - 1); render(); saveCharacter(chat.id); }
            else if (t.closest('[data-sr-next]')) { r.index = Math.min(r.versions.length - 1, r.index + 1); render(); saveCharacter(chat.id); }
            else if (t.closest('[data-sr-delete]')) {
                if (!r.versions[r.index] || !confirm('删掉这一版总结？')) return;
                r.versions.splice(r.index, 1);
                r.index = Math.max(0, Math.min(r.index, r.versions.length - 1));
                await saveCharacter(chat.id); render();
            } else if (t.closest('[data-sr-copy]')) {
                const v = r.versions[r.index];
                if (!v) return;
                try { await navigator.clipboard.writeText(parseBubbles(v.content, chat).join('\n\n')); showToast('已复制'); }
                catch (error) { showToast('复制失败，可以长按气泡选中复制'); }
            } else if (t.closest('[data-sr-journal]')) {
                const v = r.versions[r.index];
                if (v && !v.savedToJournal) await saveAsJournal(chat, v);
            } else if (t.closest('[data-sr-save-rules]')) {
                const box = screen.querySelector('[data-sr-rules]');
                if (box) r.rules = box.value;
                const saved = await saveCharacter(chat.id);
                showToast(saved === false ? '保存失败，请重试' : '总结规则已保存');
            } else if (t.closest('[data-sr-reset-rules]')) {
                r.rules = DEFAULT_RULES; await saveCharacter(chat.id); render();
            }
        });
        screen.addEventListener('change', async event => {
            const chat = currentChar();
            if (!chat) return;
            const r = room(chat);
            const t = event.target;
            if (t.matches('[data-sr-book]')) {
                const id = t.dataset.srBook;
                r.excludedBooks = t.checked ? r.excludedBooks.filter(x => x !== id) : [...new Set([...r.excludedBooks, id])];
                await saveCharacter(chat.id); render();
            } else if (t.matches('[data-sr-rules]')) {
                r.rules = t.value; await saveCharacter(chat.id);
            } else if (t.matches('[data-sr-thinking]')) {
                r.thinking = t.checked; await saveCharacter(chat.id);
            }
        });
        // 规则边打边存在内存里，切走也不丢
        screen.addEventListener('input', event => {
            const chat = currentChar();
            if (chat && event.target.matches('[data-sr-rules]')) room(chat).rules = event.target.value;
        });
        return screen;
    }

    function open() {
        const chat = currentChar();
        if (!chat) { showToast('总结间只支持私聊'); return; }
        if (!ensureScreen()) return;
        render();
        switchScreen(SCREEN_ID);
    }

    function mountButton() {
        const group = document.querySelector('#memory-journal-screen .action-btn-group');
        if (!group || group.querySelector('#summary-room-open-btn')) return;
        const button = document.createElement('button');
        button.className = 'action-btn';
        button.id = 'summary-room-open-btn';
        button.title = '总结间';
        button.setAttribute('aria-label', '总结间');
        button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="24" height="24"><path d="M5 4h14v16H5z"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>';
        button.addEventListener('click', open);
        group.insertBefore(button, group.firstChild);
    }

    function init(tries = 0) {
        if (!document.querySelector('#memory-journal-screen .action-btn-group')) {
            if (tries < 40) setTimeout(() => init(tries + 1), 250);
            return;
        }
        mountButton();
        // 群聊里藏掉入口
        const observer = new MutationObserver(() => {
            const button = document.getElementById('summary-room-open-btn');
            if (!button) { mountButton(); return; }
            button.style.display = typeof currentChatType !== 'undefined' && currentChatType !== 'private' ? 'none' : '';
        });
        const journal = document.getElementById('memory-journal-screen');
        if (journal) observer.observe(journal, { attributes: true, attributeFilter: ['class'] });
    }

    window.SummaryRoom = { open };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
    else setTimeout(init, 0);
})();
