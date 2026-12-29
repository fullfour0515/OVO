// 离线主动消息：把最新一份聊天快照同步到 VPS 上的 server/proactive，
// OVO 关着的时候由它按沉默时长生成消息并推送；OVO 打开时把这些消息拉回聊天记录。
(function () {
    'use strict';

    const STORAGE_KEY = 'ovo_proactive_v1';
    const DONE_KEY = 'ovo_proactive_done_v1';
    const CARD_ID = 'ovo-proactive-card';
    const DEFAULT_PROMPT = '[系统通知：距离上次互动已有 {间隔}，珂珂现在没有打开聊天。你可以选择要不要主动发消息，可以说你此刻想说的，可以开启新话题，也可以延续之前的对话说想说的话]';
    const DEFAULT_OPEN_PROMPT = '[系统通知：距离上次互动已有 {间隔}，珂珂开着 OVO，但有一阵子没说话了。你可以选择要不要主动发消息，可以说你此刻想说的，可以开启新话题，也可以延续之前的对话说想说的话]';
    const defaults = { enabled: false, url: '', token: '', silenceMinutes: 120, closedEnabled: true, closedMinutes: 30, openEnabled: true, openMinutes: 60, dailyCap: 3, quietStart: '', quietEnd: '', prompt: DEFAULT_PROMPT, openPrompt: DEFAULT_OPEN_PROMPT, chatId: '' };
    let captured = null;
    let pulling = false;
    let pullingSince = 0;   // 上一次拉取开始的时间；iOS 锁屏时请求会被冻住，冻住的那次不能一直占着位
    let pullAgain = false;  // 拉取进行中又被叫了一次：这次拉完马上再拉一遍
    // 同一个浏览器里开着两个 OVO 页面时，只让一个拉收件箱：另一个看到锁还新鲜就等下一轮
    const PULL_LOCK_KEY = 'ovo_proactive_pull_lock_v1';
    const PULL_STALL_MS = 120000; // 拉取超过这么久没有任何进展才算卡死（iOS 锁屏冻住的请求），每入库一条都会续上
    const instanceId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    let heartbeatTimer = null, pollTimer = null;

    function settings() {
        try { return { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') }; } catch (_) { return { ...defaults }; }
    }
    function saveSettings(value) { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); }
    function ready(s = settings()) { return s.enabled && s.url && s.token; }

    // 每轮回完以后两次上传（快照、原样请求）的结果记在本机，「查看状态」里能看到。
    // 以前失败只写控制台，手机上看不见，服务器那边也不知道为什么没收到。
    const LOG_KEY = 'ovo_proactive_sync_log_v1';
    function syncLog() { try { return JSON.parse(localStorage.getItem(LOG_KEY) || '{}') || {}; } catch (_) { return {}; } }
    function note(kind, ok, text) {
        try {
            const log = syncLog();
            log[kind] = { at: Date.now(), ok: !!ok, text: String(text || '').slice(0, 300) };
            localStorage.setItem(LOG_KEY, JSON.stringify(log));
        } catch (_) { /* 记不下也不影响聊天 */ }
    }
    function describeLog() {
        const log = syncLog();
        const line = (label, item) => item
            ? `${label}：${item.ok ? '传上去了' : '没传上去'}（${new Date(item.at).toLocaleString()}）${item.text ? ' ' + item.text : ''}`
            : `${label}：这次打开 OVO 以来还没记录`;
        return ['本机上次上传', line('快照', log.snapshot), line('原样请求', log.request)].join('\n');
    }
    let requestSkipReason = '';

    function minutesOr(value, fallback) {
        const n = Math.round(Number(value));
        return Number.isFinite(n) && n > 0 ? n : fallback;
    }

    function serverSettings(s = settings()) {
        return {
            enabled: !!s.enabled, dailyCap: Number(s.dailyCap) || 0,
            // OVO 关着 / 开着各一档：开关 + 多久没动静（分钟）。旧服务端只认 silenceMinutes，先跟着「关着」那档走。
            closedEnabled: s.closedEnabled !== false, closedMinutes: minutesOr(s.closedMinutes, 30),
            openEnabled: s.openEnabled !== false, openMinutes: minutesOr(s.openMinutes, 60),
            silenceMinutes: minutesOr(s.closedMinutes, 30),
            quietStart: s.quietStart || '', quietEnd: s.quietEnd || '',
            prompt: String(s.prompt || '').trim(),
            openPrompt: String(s.openPrompt || '').trim(),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Taipei'
        };
    }

    async function request(route, method = 'GET', body, extra = {}) {
        const s = settings();
        let url;
        try { url = new URL(s.url); } catch (_) { throw new Error('请填写主动消息服务地址'); }
        if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('服务地址必须是 https');
        if (!s.token) throw new Error('请填写 Token');
        // 没有超时的话，锁屏前发出去的请求被冻住后可能要等一分多钟才失败，期间新的拉取都进不来
        const abort = extra.keepalive ? null : new AbortController();
        const timer = abort ? setTimeout(() => abort.abort(), 15000) : null;
        const response = await fetch(url.href.replace(/\/$/, '') + route, {
            method, credentials: 'omit', cache: 'no-store', ...(abort ? { signal: abort.signal } : {}), ...extra,
            headers: { Authorization: 'Bearer ' + s.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined
        });
        const data = await response.json().catch(() => ({})).finally(() => clearTimeout(timer));
        if (!response.ok) {
            const known = { 401: 'Token 不对', 403: '服务器没允许这个网站来源（ALLOWED_ORIGINS）' };
            throw new Error(known[response.status] || data.error || `服务器返回 ${response.status}`);
        }
        return data;
    }

    // ---------- 快照 ----------

    function textOf(content) {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) return content.map(part => part?.type === 'text' ? part.text || '' : (part?.type === 'image_url' || part?.type === 'image') ? '[图片]' : '').filter(Boolean).join('\n');
        return content == null ? '' : String(content);
    }

    function stripThinking(text) {
        return String(text || '').replace(/<(thinking|think)>[\s\S]*?<\/\1>/gi, '').replace(/^[\s\S]*?<\/(thinking|think)>/i, '').trim();
    }

    // 发请求时调用：messages = [系统提示词, ...聊天记录]
    // 只认魔法屋里选中的那个角色；没选时沿用旧行为（最后聊的那个）
    function isTarget(chat, s = settings()) { return !!chat && (!s.chatId || chat.id === s.chatId); }

    function privateChats() {
        return (typeof db !== 'undefined' && Array.isArray(db.characters)) ? db.characters : [];
    }
    function chatLabel(chat) { return chat ? (chat.remarkName || chat.realName || '未命名') : ''; }

    // 她最后一条消息的真实时间。重roll、翻版本都会触发同步，用「现在」当最后消息时间的话，
    // 每 roll 一次沉默计时就被重置一次，一直 roll 就永远等不到主动消息。
    function lastUserAt(chat) {
        const history = chat?.history || [];
        for (let i = history.length - 1; i >= 0; i--) {
            const m = history[i];
            if (m && m.role === 'user' && !m.isHidden && !m.hiddenFromDisplay && !m.excludeFromContext && Number(m.timestamp) > 0) return Number(m.timestamp);
        }
        return 0;
    }

    function capture(chat, messages) {
        if (!chat || !Array.isArray(messages) || !messages.length || !isTarget(chat)) return;
        const [first, ...rest] = messages;
        captured = {
            chatId: chat.id,
            lastUserAt: lastUserAt(chat),
            charName: chat.realName || chat.remarkName || '',
            // 推送通知上显示的名字：魔法屋里填的通知发送者名，没填就用备注名
            notifyName: String(db.magicRoom?.sysNotifSenderName || '').trim() || chat.remarkName || chat.realName || '',
            systemPrompt: textOf(first.content),
            messages: rest.map(m => ({
                role: m.role === 'assistant' ? 'assistant' : 'user',
                content: m.role === 'system' ? `[系统：${textOf(m.content)}]` : textOf(m.content)
            })).filter(m => m.content)
        };
    }

    // ---------- 原样请求（给主动消息读缓存用） ----------
    // 快照是重新拼的，跟 OVO 真正发出去的请求对不上前缀，读不到缓存。这里把这一轮第一次发给官方的那份请求
    // 原封不动存下来（工具定义、系统提示、缓存标记、思考设置都不动），接上他这次的回复，单独传给服务器。
    // 服务器发主动消息时在末尾加一条提示就行，前面整段和聊天时一模一样，能读一小时缓存。
    // 只存请求体，不存请求头和请求地址（地址里可能带 key），发去哪由服务器自己配。
    let capturedRequest = null;
    let uploadedRequest = null;
    let requestRouteMissing = false;

    function captureRequest(chat, info) {
        try {
            if (!chat || !info || !info.body || !isTarget(chat) || !ready()) return;
            if (info.protocol !== 'anthropic') { capturedRequest = null; requestSkipReason = `这轮请求不是官方格式（${info.protocol || '未知'}），没存原样请求`; return; }
            requestSkipReason = '';
            const body = {};
            Object.keys(info.body).forEach(key => { if (!key.startsWith('__')) body[key] = info.body[key]; });
            capturedRequest = { chatId: chat.id, json: JSON.stringify(body), capturedAt: Date.now(), json2: '' };
        } catch (error) {
            capturedRequest = null;
            requestSkipReason = '存请求时出错：' + error.message;
            console.warn('[OvoProactive] 存请求失败', error.message);
        }
    }

    function attachReply(chat, reply) {
        if (!capturedRequest) { if (!requestSkipReason) requestSkipReason = '这轮没存到原样请求'; return; }
        if (capturedRequest.chatId !== chat.id) { capturedRequest = null; requestSkipReason = '存下的请求是别的聊天的'; return; }
        if (!reply) { capturedRequest = null; requestSkipReason = '他这轮回复去掉思考后是空的'; return; }
        try {
            const body = JSON.parse(capturedRequest.json);
            if (!Array.isArray(body.messages) || !body.messages.length) { capturedRequest = null; requestSkipReason = '存下的请求里没有聊天记录'; return; }
            body.messages.push({ role: 'assistant', content: [{ type: 'text', text: reply }] });
            capturedRequest.json2 = JSON.stringify(body);
            capturedRequest.json = '';
        } catch (error) { capturedRequest = null; requestSkipReason = '接上回复时出错：' + error.message; }
    }

    // 几份上传按先后排队：晚发的不会被早发的盖住（服务器只认最后到的那份）
    let uploadChain = Promise.resolve();
    function syncRequest(lastMessageAt, override) {
        const item = override || capturedRequest;
        // 先记下「最新传的是哪份」，她紧接着翻版本时照着这份改，不用等上一份传完
        if (item && item.json2) uploadedRequest = item.capturedAt === 1 ? null : { ...item, lastMessageAt };
        const run = uploadChain.then(() => sendRequest(lastMessageAt, item));
        uploadChain = run.catch(() => {});
        return run;
    }
    async function sendRequest(lastMessageAt, item) {
        if (requestRouteMissing) { note('request', false, '服务器没有 /sync-request 这个口（返回 404），这次打开 OVO 不再传'); return; }
        if (!item || !item.json2) { note('request', false, requestSkipReason || '这轮没有可传的原样请求'); return; }
        const s = settings();
        let url;
        try { url = new URL(s.url); } catch (_) { note('request', false, '服务地址填得不对'); return; }
        const payload = '{"chatId":' + JSON.stringify(item.chatId) + ',"protocol":"anthropic"'
            + ',"capturedAt":' + item.capturedAt + ',"lastMessageAt":' + lastMessageAt + ',"body":' + item.json2 + '}';
        const headers = { Authorization: 'Bearer ' + s.token, 'Content-Type': 'application/json' };
        let body = payload;
        if (typeof CompressionStream !== 'undefined') {
            body = await new Response(new Blob([payload]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
            headers['Content-Encoding'] = 'gzip';
        }
        const size = `${Math.max(1, Math.round((body.byteLength || body.length || 0) / 1024))}KB`;
        // 网络断了或服务器一时出错，隔几秒再试一次
        let response = null, lastError = '';
        for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, 5000));
            const abort = new AbortController();
            const timer = setTimeout(() => abort.abort(), 60000);
            try {
                response = await fetch(url.href.replace(/\/$/, '') + '/sync-request', { method: 'POST', credentials: 'omit', cache: 'no-store', headers, body, signal: abort.signal });
                if (response.ok || response.status < 500) break;
                lastError = `服务器返回 ${response.status}`;
            } catch (error) {
                response = null;
                lastError = error.name === 'AbortError' ? '一分钟没传完，超时了' : `网络出错：${error.message}`;
            } finally { clearTimeout(timer); }
        }
        if (!response) { note('request', false, `${lastError}（${size}，试了两次）`); throw new Error('原样请求同步失败：' + lastError); }
        if (response.status === 404) { requestRouteMissing = true; note('request', false, '服务器没有 /sync-request 这个口（返回 404）'); return; } // 服务器还没接这个口，这次打开页面就不再传
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            const known = { 401: 'Token 不对', 403: '服务器没允许这个网站来源', 413: '请求太大，服务器不收' };
            const reason = known[response.status] || data.error || `服务器返回 ${response.status}`;
            note('request', false, `${reason}（${size}）`);
            throw new Error(`原样请求同步失败：${reason}`);
        }
        note('request', true, size);
        if (capturedRequest === item) capturedRequest = null; // 传上去了就不留在 capturedRequest 里
        // 传上去的那份在排队时已经记进 uploadedRequest，她回头删改消息时照着改了再传（只在内存里，刷新页面就没了）
    }

    // 每次回复完成时调用：把这次回复接到快照后面，同步上去
    function afterReply(chat, fullResponse) {
        if (!ready() || !chat || !isTarget(chat)) return;
        if (!captured || captured.chatId !== chat.id) {
            const why = !captured ? '这轮没拿到快照（请求不是走普通聊天那条路拼的）' : '手上的快照是别的聊天的';
            note('snapshot', false, why);
            note('request', false, why + '，原样请求也就没传');
            return;
        }
        const reply = stripThinking(fullResponse);
        if (reply) captured.messages.push({ role: 'assistant', content: reply });
        captured.messages = captured.messages.slice(-400);
        attachReply(chat, reply);
        const count = captured.messages.length;
        sync().then(() => note('snapshot', true, `${count} 条`))
            .catch(error => { note('snapshot', false, error.name === 'AbortError' ? '15 秒没传完，超时了' : error.message); console.warn('[OvoProactive] 同步失败', error.message); });
        syncRequest(Math.min(Date.now(), captured.lastUserAt || Date.now())).catch(error => console.warn('[OvoProactive]', error.message));
        remember(chat);
    }

    function sync() {
        if (!captured) return request('/sync', 'POST', { settings: serverSettings() });
        const { lastUserAt: at, ...snapshot } = captured;
        return request('/sync', 'POST', { settings: serverSettings(), snapshot: { ...snapshot, lastMessageAt: Math.min(Date.now(), at || Date.now()) } });
    }

    // 通话里说话也算有动静：把快照的「最后一条」挪到现在，免得通话中途被当成冷场发主动消息。
    // 一分钟最多报一次。
    let lastTouch = 0;
    function touch(chatId) {
        if (!ready() || !captured || (chatId && captured.chatId !== chatId)) return;
        if (Date.now() - lastTouch < 60000) return;
        lastTouch = Date.now();
        captured.lastUserAt = Date.now();
        sync().catch(error => console.warn('[OvoProactive] 同步失败', error.message));
    }

    // 她每发一条就报给服务器：沉默从这一条算起，内容也先记上。
    // 以前只在他回完以后才同步，她发了但生成没发出去、失败了、或者只发不点回复，服务器都不知道，
    // 还按上一次回复的时间算沉默，人刚说完话就被当成冷场。
    let touchQueue = [], touchChatId = '', touchTimer = null;
    function flushTouches(final = false) {
        clearTimeout(touchTimer);
        touchTimer = null;
        const items = touchQueue.splice(0);
        if (!items.length || !touchChatId || !ready()) return;
        request('/sync', 'POST', { touch: { chatId: touchChatId, items } }, final ? { keepalive: true } : {})
            .catch(error => console.warn('[OvoProactive] 报到失败', error.message));
    }
    function userSent(chatId, message) {
        try {
            if (!ready() || !message || message.role !== 'user') return;
            if (message.isHidden || message.hiddenFromDisplay || message.excludeFromContext) return;
            const chat = (db.characters || []).find(c => c.id === chatId);
            if (!chat || !isTarget(chat)) return;
            const at = Math.min(Date.now(), Number(message.timestamp) || Date.now());
            const text = textOf(message.content).slice(0, 8000);
            if (captured && captured.chatId === chatId) {
                captured.lastUserAt = Math.max(captured.lastUserAt || 0, at);
                if (text) { captured.messages.push({ role: 'user', content: text }); captured.messages = captured.messages.slice(-400); }
            }
            if (touchChatId && touchChatId !== chatId) flushTouches();
            touchChatId = chatId;
            touchQueue.push({ at, text });
            // 连着发几条只报一次
            clearTimeout(touchTimer);
            touchTimer = setTimeout(flushTouches, 1500);
        } catch (error) {
            console.warn('[OvoProactive] 记录发送失败', error.message);
        }
    }

    // ---------- 删改消息以后跟着改 ----------
    // 快照和原样请求都是他回完那一刻拍的。之后她删掉或改了某条消息，服务器手上还是旧的，
    // 主动消息就会接着一句已经不在聊天里的话说。存聊天时对一下：拍快照时在的消息少了或变了，
    // 快照按现在的聊天记录重拼一份；原样请求把那几句删掉或换掉再传；对不上就让服务器那份作废，改走快照。
    let known = null;   // { chatId, sigs: Map(id → 内容), lines: Map(id → 发给模型时的那段文字) }
    let fixTimer = null;
    function sigOf(m) {
        const parts = Array.isArray(m.parts) ? m.parts.map(p => p && (p.type === 'text' || p.type === 'html') ? p.text || '' : p && p.type || '').join('\u0001') : '';
        return JSON.stringify([m.role, textOf(m.content), parts, !!m.isHidden, !!m.excludeFromContext, !!m.isContextDisabled]);
    }
    function serializedLines(chat) {
        if (typeof getChatRequestHistory !== 'function' || typeof serializeChatHistoryMessages !== 'function') return null;
        const slice = getChatRequestHistory(chat, 'private');
        const out = serializeChatHistoryMessages(chat, 'private', slice, {}, {}, false);
        if (out.length !== slice.length) return null;
        return slice.map((m, i) => ({ id: m && m.id, role: out[i].role, text: textOf(out[i].content) }));
    }
    function remember(chat) {
        try {
            const lines = serializedLines(chat);
            known = {
                chatId: chat.id,
                sigs: new Map((chat.history || []).filter(m => m && m.id).map(m => [m.id, sigOf(m)])),
                lines: new Map((lines || []).filter(l => l.id).map(l => [l.id, l.text]))
            };
        } catch (error) { known = null; console.warn('[OvoProactive] 记快照对应的消息失败', error.message); }
    }
    // 在请求体里把 from 换成 to（to 为空就是删掉），从最后一条往前找，连带去掉多出来的换行
    function replaceInBody(body, from, to) {
        if (!from) return false;
        const variants = to ? [[from, to]] : [[from + '\n\n', ''], ['\n\n' + from, ''], [from + '\n', ''], ['\n' + from, ''], [from, '']];
        const msgs = body.messages || [];
        for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i];
            const blocks = typeof m.content === 'string' ? null : Array.isArray(m.content) ? m.content : [];
            const texts = blocks ? blocks.filter(b => b && b.type === 'text' && typeof b.text === 'string') : [m];
            const key = blocks ? 'text' : 'content';
            for (let j = texts.length - 1; j >= 0; j--) {
                const holder = texts[j];
                const pair = variants.find(([f]) => holder[key].includes(f));
                if (!pair) continue;
                const at = holder[key].lastIndexOf(pair[0]);
                holder[key] = holder[key].slice(0, at) + pair[1] + holder[key].slice(at + pair[0].length);
                if (!to && !holder[key].trim()) {
                    if (blocks) blocks.splice(blocks.indexOf(holder), 1);
                    if (!blocks || !blocks.some(b => b && b.type !== 'text' || (b && b.text && b.text.trim()))) msgs.splice(i, 1);
                }
                return true;
            }
        }
        return false;
    }
    function historySaved(chatId) {
        if (!known || known.chatId !== chatId || !ready()) return;
        clearTimeout(fixTimer);
        fixTimer = setTimeout(() => followEdits(chatId), 800);
    }
    function followEdits(chatId) {
        try {
            const chat = privateChats().find(c => c.id === chatId);
            if (!chat || !known || known.chatId !== chatId || !isTarget(chat)) return;
            const now = new Map((chat.history || []).filter(m => m && m.id).map(m => [m.id, m]));
            const removed = [], edited = [];
            for (const [id, sig] of known.sigs) {
                const m = now.get(id);
                if (!m) removed.push(id);
                else if (sigOf(m) !== sig) edited.push(id);
            }
            if (!removed.length && !edited.length) return;
            const lines = serializedLines(chat);
            const newText = new Map((lines || []).map(l => [l.id, l.text]));
            const old = known.lines;
            remember(chat);
            const what = `${removed.length ? `删了 ${removed.length} 条` : ''}${removed.length && edited.length ? '、' : ''}${edited.length ? `改了 ${edited.length} 条` : ''}`;
            // 快照：按现在的聊天记录整份重拼，系统提示词用原来那份
            if (captured && captured.chatId === chatId && lines) {
                captured.messages = lines.map(l => ({ role: l.role === 'assistant' ? 'assistant' : 'user', content: l.text })).filter(m => m.content).slice(-400);
                captured.lastUserAt = lastUserAt(chat);
                const count = captured.messages.length;
                sync().then(() => note('snapshot', true, `${what}，快照跟着重拼了（${count} 条）`))
                    .catch(error => note('snapshot', false, `${what}，重拼的快照没传上去：${error.message}`));
            } else {
                note('snapshot', false, `${what}，但这次打开 OVO 以后还没拍过快照，下一轮他回完才会更新`);
            }
            // 原样请求：照着改；改不了就作废，服务器会改用上面那份快照
            const at = Math.min(Date.now(), lastUserAt(chat) || Date.now());
            let patched = null;
            const touched = [...removed, ...edited].filter(id => old.has(id) && (removed.includes(id) || old.get(id) !== newText.get(id)));
            // 新冒出来的（翻回旧版本、重回后换上的那几条）：原样请求里没有，得补上
            const added = (lines || []).map((l, i) => ({ ...l, i })).filter(l => l.id && !old.has(l.id) && l.text);
            if ((!touched.length && !added.length) || requestRouteMissing) return; // 改的都是不进上下文的（思考、隐藏的），原样请求不用动
            if (uploadedRequest && uploadedRequest.chatId === chatId) {
                try {
                    const body = JSON.parse(uploadedRequest.json2);
                    const ok = removed.every(id => !old.has(id) || replaceInBody(body, old.get(id), ''))
                        && edited.every(id => !old.has(id) || !newText.has(id) || old.get(id) === newText.get(id) || replaceInBody(body, old.get(id), newText.get(id)));
                    // 补新冒出来的：只认接在最后、全是他说的那种（翻版本就是这样），别的情况对不上就作废
                    let addOk = true;
                    if (ok && added.length) {
                        const firstAdded = added[0].i;
                        const tailOnly = added.every((l, k) => l.i === firstAdded + k) && firstAdded + added.length === lines.length;
                        if (!tailOnly || added.some(l => l.role !== 'assistant') || !Array.isArray(body.messages) || !body.messages.length) addOk = false;
                        else {
                            const text = added.map(l => l.text).join('\n');
                            const last = body.messages[body.messages.length - 1];
                            if (last && last.role === 'assistant') {
                                if (typeof last.content === 'string') last.content = last.content ? last.content + '\n' + text : text;
                                else if (Array.isArray(last.content)) last.content.push({ type: 'text', text });
                                else addOk = false;
                            } else body.messages.push({ role: 'assistant', content: [{ type: 'text', text }] });
                        }
                    }
                    if (ok && addOk) patched = { ...uploadedRequest, json2: JSON.stringify(body) };
                } catch (_) { patched = null; }
            }
            const item = patched || { chatId, capturedAt: 1, json2: JSON.stringify({ messages: [] }) };
            syncRequest(at, item)
                .then(() => { note('request', true, patched ? `${what}，原样请求跟着改了` : `${what}，原样请求对不上，已作废，主动消息改用快照`); })
                .catch(error => console.warn('[OvoProactive]', error.message));
        } catch (error) {
            console.warn('[OvoProactive] 跟着删改失败', error.message);
        }
    }

    // ---------- 收件箱 ----------

    // 正在入库的条目：存库慢的时候（大聊天要几十秒）下一次拉取可能撞上同一条，先记一笔别插两遍
    const handling = new Set();
    // 正在入库的主动消息：chatId → 打 id 的函数。saveCharacter 每次真正写库前都会叫 beforeChatSave，
    // 不管是 handleAiReplyContent 末尾的存库、气泡未读数的存库还是别的，写进库的那份都已经带着 proactiveItemId
    const pendingStamps = new Map();
    function beforeChatSave(record) {
        const stamp = record && pendingStamps.get(record.id);
        if (stamp) stamp();
    }
    // 入库到一半（带 proactivePartial）的不算已入库：下次拉取先清掉半截再整条重插
    const inHistory = (chat, id) => Array.isArray(chat && chat.history) && chat.history.some(m => m && m.proactiveItemId === id && !m.proactivePartial);
    function dropPartial(chat, id) {
        if (!Array.isArray(chat && chat.history)) return;
        if (chat.history.some(m => m && m.proactiveItemId === id && m.proactivePartial)) chat.history = chat.history.filter(m => !(m && m.proactiveItemId === id));
    }

    function doneIds() { try { return new Set(JSON.parse(localStorage.getItem(DONE_KEY) || '[]')); } catch (_) { return new Set(); } }
    function rememberDone(ids) { localStorage.setItem(DONE_KEY, JSON.stringify([...ids].slice(-200))); }

    function traceCards(item) {
        const trace = Array.isArray(item.toolTrace) ? item.toolTrace : [];
        return trace.filter(t => t && (t.name || t.toolName)).map((t, k) => {
            const name = String(t.name || t.toolName);
            const input = t.input !== undefined ? t.input : t.args;
            const args = input && typeof input === 'object' ? JSON.stringify(input) : String(input || '');
            const ok = !(t.isError || t.is_error);
            const text = String(t.text || '');
            const images = (Array.isArray(t.images) ? t.images : [])
                .filter(img => img && typeof img.data === 'string' && img.data && img.data.length <= 2000000)
                .map(img => ({ mimeType: img.mime || img.mimeType || 'image/png', data: img.data }));
            const result = text.length > 1500 ? `${text.slice(0, 1500)}…（已截短）` : text;
            const summary = clip(text || (images.length ? '[返回了图片]' : ''), 80) || (ok ? '调用完成' : '调用失败');
            const id = `pro_${item.id}_${k}`;
            return {
                id: `mcp_${id}`,
                role: 'assistant',
                type: 'mcp_activity',
                content: summary,
                excludeFromContext: true,
                timestamp: item.createdAt,
                mcpActivity: {
                    id, connectionId: '', connectionName: String(t.connectionName || t.server || ''),
                    toolName: name, title: name, summary, status: ok ? 'success' : 'failed', detail: '',
                    record: { ...(images.length ? { images } : {}), toolName: name, connectionName: String(t.connectionName || t.server || ''), args, ok, result },
                    updatedAt: item.createdAt
                }
            };
        });
    }

    // 主动消息也挂 token 小标签：服务器在这条里带上 usage（官方格式或 OpenAI 格式都认）才挂，没带就不挂
    function stampTokens(item, added) {
        try {
            const u = item && item.usage;
            if (!u || typeof u !== 'object' || !window.OvoTokenBadge?.stamp || !added.length) return;
            const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
            let usage;
            if (num(u.input_tokens) != null || num(u.output_tokens) != null) {
                const raw = num(u.input_tokens) || 0, cached = num(u.cache_read_input_tokens) || 0, write = num(u.cache_creation_input_tokens) || 0;
                usage = { input: raw + cached + write, rawInput: raw, cached, cacheWrite: write, output: num(u.output_tokens) };
            } else {
                const cached = num(u.prompt_tokens_details?.cached_tokens) || 0;
                usage = { input: num(u.prompt_tokens), cached, output: num(u.completion_tokens), thinking: num(u.completion_tokens_details?.reasoning_tokens) };
            }
            const at = Number(item.createdAt) || Date.now();
            window.OvoTokenBadge.stamp({ usage, model: String(item.model || ''), at, doneAt: at }, added);
        } catch (error) {
            console.warn('[OvoProactive] token 标签没挂上', error.message);
        }
    }

    // 跟服务器 skipOf 同一个规则：有一行是 [不发]，或整段以 [不发] 收尾
    function skipOf(text) {
        const raw = String(text || '');
        const whole = /^\s*[\[【]?\s*不发\s*[\]】]?\s*[。.!！]?\s*$/;
        if (!raw.trim()) return null;
        if (whole.test(raw)) return { draft: '' };
        const lines = raw.split('\n');
        const tail = /[\[【]\s*不发\s*[\]】]\s*[。.!！]?\s*$/;
        if (!lines.some(line => line.trim() && whole.test(line)) && !tail.test(raw)) return null;
        const draft = lines.filter(line => !whole.test(line)).join('\n').replace(tail, '').replace(/\n{3,}/g, '\n\n').trim();
        return { draft };
    }

    // 「几点几分唤醒，他选择了不发」：她看到这条通知；他下一轮也看到这条记录，但看不到当时的 thinking
    function skipNotice(chat, skip) {
        const at = Number(skip.at) || Date.now();
        const d = new Date(at), now = new Date();
        const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        const sameDay = d.toDateString() === now.toDateString();
        const when = sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
        const name = (chat && (chat.realName || chat.name)) || '他';
        const text = `${when} 触发唤醒，${name}选择了不发`;
        const stamp = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
        // content 给聊天窗口画通知；parts 是发给他的那句（不带 thinking）
        const forHim = `[system: ${stamp} 主动消息唤醒了你一次，你选择了不发]`;
        return {
            id: `proskip_${skip.id}`, role: 'system', type: 'proactive_skip', timestamp: at,
            content: `[system-display:${text}]`, parts: [{ type: 'text', text: forHim }],
            proactiveSkipText: text, proactiveThinking: String(skip.thinking || '').replace(/<\/?(thinking|think)>/gi, '').trim(),
            isProactiveSkip: true, proactiveItemId: skip.id,
            // 这一轮他用过的工具：点开通知能看到「调用：…」，点它看详情（只给她看）。图片不存，免得每次唤醒都往聊天里塞大图
            ...(Array.isArray(skip.toolTrace) && skip.toolTrace.length ? { proactiveTools: skipTools(skip, at) } : {})
        };
    }

    function skipTools(skip, at) {
        const lite = skip.toolTrace.map(t => (t && typeof t === 'object') ? { ...t, images: undefined, text: t.text || (Array.isArray(t.images) && t.images.length ? '[返回了图片，没存]' : t.text) } : t);
        return traceCards({ id: `skip_${skip.id}`, toolTrace: lite, createdAt: at }).map(card => {
            const rec = card.mcpActivity.record || {};
            card.mcpActivity.detail = [rec.args ? `参数：${rec.args}` : '', rec.result ? `结果：${rec.result}` : ''].filter(Boolean).join('\n\n');
            return card;
        });
    }

    function readPullLock() { try { return JSON.parse(localStorage.getItem(PULL_LOCK_KEY) || 'null'); } catch (_) { return null; } }
    function holdPullLock() {
        const lock = readPullLock();
        if (lock && lock.id !== instanceId && Date.now() - (Number(lock.t) || 0) < PULL_STALL_MS) return false;
        try { localStorage.setItem(PULL_LOCK_KEY, JSON.stringify({ id: instanceId, t: Date.now() })); } catch (_) {}
        return readPullLock()?.id === instanceId;
    }
    function releasePullLock() {
        try { if (readPullLock()?.id === instanceId) localStorage.removeItem(PULL_LOCK_KEY); } catch (_) {}
    }
    // 每往前走一步就续一下：本页的「卡死」判断和跨页面的锁都按最后一次进展算，不按开始时间算
    function pullProgress() {
        pullingSince = Date.now();
        try { if (readPullLock()?.id === instanceId) localStorage.setItem(PULL_LOCK_KEY, JSON.stringify({ id: instanceId, t: pullingSince })); } catch (_) {}
    }

    async function pullInbox() {
        if (!ready() || typeof db === 'undefined' || !Array.isArray(db.characters) || typeof handleAiReplyContent !== 'function') return 0;
        // 正在拉就排队，不并发；只有很久没有进展（请求被冻住）才放下一次进来
        if (pulling && Date.now() - pullingSince < PULL_STALL_MS) { pullAgain = true; return 0; }
        if (!holdPullLock()) { pullAgain = false; return 0; }
        pulling = true;
        pullingSince = Date.now();
        pullAgain = false;
        try {
            const { items = [], skips = [] } = await request('/inbox');
            pullProgress();
            if (!items.length && !(Array.isArray(skips) && skips.length)) return 0;
            let done = doneIds();
            const taken = [];
            let shown = 0;
            // 消息和「选了不发」按时间排在一起入库
            const queue = [
                ...items.map(item => ({ item, at: Number(item.createdAt) || 0 })),
                ...(Array.isArray(skips) ? skips : []).filter(skip => skip && typeof skip.id === 'string').map(skip => ({ skip, at: Number(skip.at) || 0 }))
            ].sort((a, b) => a.at - b.at);
            for (const entry of queue) {
                pullProgress();
                done = new Set([...done, ...doneIds()]); // 别的页面或上一次没拉完的已经记下的，也算
                if (entry.skip) {
                    const skip = entry.skip;
                    const chat = db.characters.find(c => c.id === skip.chatId);
                    if (handling.has(skip.id)) continue;
                    if (done.has(skip.id) || !chat || inHistory(chat, skip.id)) { taken.push(skip.id); continue; }
                    (chat.history ||= []).push(skipNotice(chat, skip));
                    if (typeof currentChatId !== 'undefined' && currentChatId === skip.chatId && typeof renderMessages === 'function') renderMessages(false, true);
                    if (typeof saveCharacter === 'function') await saveCharacter(skip.chatId);
                    done.add(skip.id);
                    rememberDone(done);
                    taken.push(skip.id);
                    continue;
                }
                const item = entry.item;
                const chat = db.characters.find(c => c.id === item.chatId);
                if (handling.has(item.id)) continue;
                if (done.has(item.id) || !chat || inHistory(chat, item.id)) { taken.push(item.id); continue; }
                handling.add(item.id);
                try {
                // 服务器没认出来的「先写一句再 [不发]」：照样当不发，写了的那句放进可点开的思考里
                const skipped = skipOf(item.text);
                if (skipped) {
                    const thinking = [item.thinking, skipped.draft ? `（写了但没发：${skipped.draft}）` : ''].filter(Boolean).join('\n\n');
                    (chat.history ||= []).push(skipNotice(chat, { id: item.id, at: item.createdAt, thinking }));
                    if (typeof currentChatId !== 'undefined' && currentChatId === item.chatId && typeof renderMessages === 'function') renderMessages(false, true);
                    if (typeof saveCharacter === 'function') await saveCharacter(item.chatId);
                    done.add(item.id);
                    rememberDone(done);
                    taken.push(item.id);
                    continue;
                }
                dropPartial(chat, item.id);
                const before = new Set((chat.history || []).map(m => m.id));
                // 这一条新进来的气泡：打上 proactiveItemId、改回服务器生成的时间。
                // 在 handleAiReplyContent 里面每次存库之前都先打一遍，所以哪怕中途被杀，库里的那份也带着 id，下次拉取认得出来，不会再插一份
                const stampAdded = (final = false) => {
                    const fresh = (chat.history || []).filter(m => m && !before.has(m.id));
                    fresh.forEach((m, i) => {
                        m.timestamp = (Number(item.createdAt) || m.timestamp) + i; m.fromProactiveServer = true; m.proactiveItemId = item.id;
                        if (final) delete m.proactivePartial; else m.proactivePartial = true;
                    });
                    return fresh;
                };
                // 他在主动消息里调过的工具，按 调用→返回(含图)→正文 的顺序先入库，
                // 用跟在线时一样的工具卡片，之后几轮照常带进上下文，编辑回复时也照常能清掉。
                traceCards(item).forEach(card => chat.history.push(card));
                // 思考原文包回 <thinking>，交给 OVO 现成的思考块折叠显示，不进上下文
                const raw = item.thinking ? `<thinking>${String(item.thinking).replace(/<\/?(thinking|think)>/gi, '')}</thinking>\n${item.text}` : item.text;
                // VPS 发的时候已经推过一次了，拉回来入库不再弹本地通知
                window.__ovoProactivePulling = (window.__ovoProactivePulling || 0) + 1;
                try {
                    pendingStamps.set(item.chatId, () => stampAdded(false));
                    await handleAiReplyContent(raw, chat, item.chatId, 'private', true, false, { proactiveServer: true, createdAt: item.createdAt });
                } finally { window.__ovoProactivePulling--; }
                pendingStamps.set(item.chatId, () => stampAdded(true));
                const added = stampAdded(true);
                stampTokens(item, added);
                // 先画出来再存：手机刚解锁时存库可能慢，不让气泡等存库
                if (typeof currentChatId !== 'undefined' && currentChatId === item.chatId && typeof renderMessages === 'function') renderMessages(false, true);
                if (typeof saveCharacter === 'function') await saveCharacter(item.chatId);
                done.add(item.id);
                rememberDone(done);
                taken.push(item.id);
                shown++;
                } finally { handling.delete(item.id); pendingStamps.delete(item.chatId); }
            }
            await request('/ack', 'POST', { ids: taken });
            return shown;
        } finally {
            pulling = false;
            releasePullLock();
            if (pullAgain) { pullAgain = false; setTimeout(() => pullInbox().catch(error => console.warn('[OvoProactive] 拉取失败', error.message)), 300); }
        }
    }

    // 刚解锁时网络常常还没接上，第一次拉取失败就隔几秒再试，最多三次
    async function pullSoon(tries = 3) {
        for (let i = 0; i < tries; i++) {
            try { return await pullInbox(); }
            catch (error) {
                console.warn('[OvoProactive] 拉取失败', error.message);
                if (i < tries - 1) await new Promise(resolve => setTimeout(resolve, 2500 * (i + 1)));
            }
        }
        return 0;
    }

    // ---------- 在线心跳：开着的时候 VPS 不发 ----------

    function heartbeat(final = false) {
        if (!ready()) return;
        request('/heartbeat', 'POST', {}, final ? { keepalive: true } : {}).catch(() => {});
    }

    function onVisible() {
        if (!ready()) return;
        heartbeat();
        pullSoon();
        clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => { if (document.visibilityState === 'visible') heartbeat(); }, 60000);
        // 开着的时候自己隔一会儿看一眼收件箱，不全指望推送叫醒页面（iOS 上常叫不醒）
        clearInterval(pollTimer);
        pollTimer = setInterval(() => { if (document.visibilityState === 'visible') pullInbox().catch(() => {}); }, 20000);
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') onVisible();
        else { flushTouches(true); clearInterval(heartbeatTimer); clearInterval(pollTimer); heartbeat(true); }
    });
    window.addEventListener('pagehide', () => { flushTouches(true); heartbeat(true); });
    // iOS 从后台回来有时只发 pageshow / focus，不发 visibilitychange
    window.addEventListener('pageshow', event => { if (event.persisted) onVisible(); });
    window.addEventListener('focus', () => { if (document.visibilityState === 'visible') pullSoon(); });
    // 推送到了而页面正开着（比如在后台但没被冻住）：后台脚本叫一声，马上拉
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', event => {
        if (event.data && event.data.type === 'ovo-proactive-pull') pullSoon();
    });
    // 等聊天数据载入再拉
    let waited = 0;
    const boot = setInterval(() => {
        waited++;
        if ((typeof db !== 'undefined' && Array.isArray(db.characters) && db.characters.length) || waited > 30) { clearInterval(boot); onVisible(); }
    }, 1000);

    // ---------- 设置卡片（魔法屋 → 运行与通知） ----------

    function escapeAttr(value) { return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

    function clip(text, n = 300) {
        const t = String(text || '').replace(/\s+/g, ' ').trim();
        return t.length > n ? t.slice(0, n - 1) + '…' : t;
    }

    function describeStatus(s) {
        const parts = [];
        const pick = settings().chatId ? privateChats().find(c => c.id === settings().chatId) : null;
        if (s.chatName) parts.push(`快照：和${s.chatName}的 ${s.messageCount} 条记录`);
        else parts.push('还没有快照：开着这个开关和他聊一句就会同步');
        if (pick && s.chatName && ![pick.realName, pick.remarkName].includes(s.chatName)) parts.push(`快照还是${s.chatName}的，去和${chatLabel(pick)}聊一句，等他回完就换过来`);
        parts.push(`今天已发 ${s.todayCount}${s.settings ? ` / ${s.settings.dailyCap}` : ''} 条`);
        parts.push(`现在：${s.waiting}`);
        if (!s.apiReady) parts.push('服务器还没填 API');
        if (!s.push?.length) parts.push('服务器还没配推送');
        if (s.lastRun) parts.push(`上次：${new Date(s.lastRun.at).toLocaleString()} ${s.lastRun.result}`);
        // 上次那条推送送没送到推送服务器（看不到推送时先看这一行）
        if (Array.isArray(s.lastRun?.push) && s.lastRun.push.length) {
            const said = s.lastRun.push.map(r => {
                const [kind, code] = String(r).split(':');
                const who = kind === 'bark' ? 'Bark' : '系统通知';
                if (code === '200') return `${who}已送出`;
                if (kind === 'webpush' && code === '404') return '系统通知没送出：这台手机在推送服务器上的登记过期了（打开 OVO 会自动重新登记）';
                return `${who}没送出（${code}）`;
            });
            parts.push(`上次推送：${[...new Set(said)].join('；')}`);
        }
        if (s.lastRun?.tools?.length) {
            const names = { get_phone_status: '看了手机状态', get_screenshot: '看了截图', await_new_screenshot: '等你的新截图', send_notification: '给你发了通知' };
            parts.push(`他查岗：${s.lastRun.tools.map(t => names[t] || t).join('、')}`);
        }
        if (s.lastRun?.thinking) parts.push(`他当时在想：${clip(s.lastRun.thinking)}`);
        return parts.join('\n');
    }

    function mountCard() {
        if (document.getElementById(CARD_ID)) return true;
        const panel = document.getElementById('magic-room-panel-runtime');
        if (!panel) return false;
        const s = settings();
        const card = document.createElement('div');
        card.id = CARD_ID;
        card.className = 'kkt-group magic-room-card';
        card.innerHTML = `
            <div class="magic-room-card-heading"><h2>离线主动消息</h2><p>OVO 没开着的时候，由你 VPS 上的服务按沉默时长主动发消息并推送；打开 OVO 自动收进聊天记录。</p></div>
            <div class="kkt-item"><div class="kkt-item-label">开启</div><div class="kkt-item-control"><label class="kkt-switch"><input type="checkbox" data-k="enabled" ${s.enabled ? 'checked' : ''} aria-label="开启离线主动消息"><span class="kkt-slider"></span></label></div></div>
            <div class="ovo-proactive-fields">
                <label class="ovo-proactive-wide">谁来主动找你<select data-k="chatId"></select></label>
                <label>服务地址<input type="url" data-k="url" placeholder="https://你的子域名" value="${escapeAttr(s.url)}"></label>
                <label>Token<input type="password" data-k="token" placeholder="服务器 .env 里的 CLIENT_TOKEN" value="${escapeAttr(s.token)}" autocomplete="off"></label>
                <div class="ovo-proactive-row">OVO 关着时，多久没动静就来找你（分钟）<span class="ovo-proactive-pair"><label class="kkt-switch"><input type="checkbox" data-k="closedEnabled" ${s.closedEnabled !== false ? 'checked' : ''} aria-label="OVO 关着时主动找你"><span class="kkt-slider"></span></label><input type="number" data-k="closedMinutes" min="5" max="2880" value="${escapeAttr(s.closedMinutes)}"></span></div>
                <div class="ovo-proactive-row">OVO 开着时，多久没动静也来找你（分钟）<span class="ovo-proactive-pair"><label class="kkt-switch"><input type="checkbox" data-k="openEnabled" ${s.openEnabled !== false ? 'checked' : ''} aria-label="OVO 开着时主动找你"><span class="kkt-slider"></span></label><input type="number" data-k="openMinutes" min="5" max="2880" value="${escapeAttr(s.openMinutes)}"></span></div>
                <label>每天最多几条<input type="number" data-k="dailyCap" min="0" max="24" value="${escapeAttr(s.dailyCap)}"></label>
                <label>免打扰开始<input type="time" data-k="quietStart" value="${escapeAttr(s.quietStart)}"></label>
                <label>免打扰结束<input type="time" data-k="quietEnd" value="${escapeAttr(s.quietEnd)}"></label>
                <label class="ovo-proactive-wide">OVO 关着时叫醒他说的话（{间隔} 会换成过了多久；他可以选择不发）<textarea data-k="prompt" rows="4">${escapeAttr(s.prompt)}</textarea></label>
                <label class="ovo-proactive-wide">OVO 开着时叫醒他说的话（点「现在发一条试试」也用这份）<textarea data-k="openPrompt" rows="4">${escapeAttr(s.openPrompt)}</textarea></label>
            </div>
            <div class="ovo-proactive-actions">
                <button type="button" class="btn btn-primary" data-act="save">保存并同步</button>
                <button type="button" class="btn btn-secondary" data-act="status">查看状态</button>
                <button type="button" class="btn btn-secondary" data-act="trigger">现在发一条试试</button>
            </div>
            <pre class="ovo-proactive-status" aria-live="polite"></pre>`;
        panel.appendChild(card);
        const status = card.querySelector('.ovo-proactive-status');
        const picker = card.querySelector('select[data-k="chatId"]');
        const fillPicker = () => {
            const chosen = settings().chatId;
            const chats = privateChats();
            const options = ['<option value="">最后聊过的那个（不固定）</option>']
                .concat(chats.map(c => `<option value="${escapeAttr(c.id)}">${escapeAttr(chatLabel(c))}</option>`));
            if (chosen && !chats.some(c => c.id === chosen)) options.push(`<option value="${escapeAttr(chosen)}">（已删除的聊天）</option>`);
            picker.innerHTML = options.join('');
            picker.value = chosen || '';
        };
        fillPicker();
        document.getElementById('magic-room-tab-runtime')?.addEventListener('click', fillPicker);
        const read = () => {
            const next = settings();
            card.querySelectorAll('[data-k]').forEach(input => { next[input.dataset.k] = input.type === 'checkbox' ? input.checked : input.value.trim(); });
            next.closedMinutes = minutesOr(next.closedMinutes, 30);
            next.openMinutes = minutesOr(next.openMinutes, 60);
            next.dailyCap = Number(next.dailyCap) || 0;
            if (!next.prompt) next.prompt = DEFAULT_PROMPT;
            if (!next.openPrompt) next.openPrompt = DEFAULT_OPEN_PROMPT;
            saveSettings(next);
            return next;
        };
        const run = async (label, job) => {
            status.textContent = `${label}…`;
            try { status.textContent = await job(); } catch (error) { status.textContent = `${label}失败：${error.message}`; }
        };
        card.addEventListener('click', event => {
            const act = event.target.closest('[data-act]')?.dataset.act;
            if (!act) return;
            const s2 = read();
            if (!s2.url || !s2.token) { status.textContent = '先填服务地址和 Token'; return; }
            if (act === 'save') run('同步', async () => { const r = await sync(); if (s2.enabled) onVisible(); return '已保存。\n' + describeStatus(r); });
            if (act === 'status') run('查询', async () => {
                let server;
                try { server = describeStatus(await request('/status')); } catch (error) { server = `服务器状态查不到：${error.message}`; }
                return `${describeLog()}\n\n${server}`;
            });
            if (act === 'trigger') run('生成', async () => {
                const r = await request('/trigger', 'POST', {});
                if (r.skipped) return `他这次选择了不发${r.thinking ? `\n他当时在想：${clip(r.thinking)}` : ''}`;
                const shown = await pullInbox().catch(() => 0);
                return `已生成，推送：${(r.pushed || []).join('，') || '没配推送'}${shown ? '\n已收进聊天记录' : ''}`;
            });
        });
        return true;
    }

    if (!mountCard()) {
        document.addEventListener('DOMContentLoaded', mountCard, { once: true });
        window.addEventListener('load', mountCard, { once: true });
        const observer = new MutationObserver(() => { if (mountCard()) observer.disconnect(); });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (!document.querySelector('link[href="css/modules/proactive.css"]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'css/modules/proactive.css';
        document.head.appendChild(link);
    }

    // 便携设置页用：改几个开关/分钟数，存下来、同步魔法屋里那张卡片，配好了服务就顺手同步上去
    function patch(changes) {
        const next = { ...settings(), ...changes };
        if ('closedMinutes' in changes) next.closedMinutes = minutesOr(next.closedMinutes, 30);
        if ('openMinutes' in changes) next.openMinutes = minutesOr(next.openMinutes, 60);
        saveSettings(next);
        document.getElementById(CARD_ID)?.querySelectorAll('[data-k]').forEach(input => {
            const k = input.dataset.k;
            if (!(k in changes)) return;
            if (input.type === 'checkbox') input.checked = !!next[k]; else input.value = next[k];
        });
        if (!next.url || !next.token) return Promise.resolve(false);
        return sync().then(() => { if (next.enabled) onVisible(); return true; });
    }

    window.OvoProactive = { beforeChatSave, capture, captureRequest, afterReply, sync, touch, userSent, pullInbox, settings, patch, historySaved };
})();
