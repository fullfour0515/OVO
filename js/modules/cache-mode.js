// --- 缓存友好模式 + 手动上下文起点 ---
// 缓存友好模式（API 设置 → 主模型，在「时间感知加强」下面，存本机 localStorage）开着时：
//   - 系统提示词里不再放每分钟都在变的当前时间和天气，只留时区这种固定信息；
//   - 每轮最后一条用户消息末尾带它自己发出时的 <current_time>（Kelivo 的做法），发出后不再变；
//   - 天气变了才在那条用户消息末尾带一次 <environment>，记在消息上，之后原样重发。
// 上下文起点（长按消息）：设了起点就不再按条数滚动，从起点开始的消息全部发送，直到你重新标记。
(function () {
    'use strict';

    const STORAGE_KEY = 'ovo_cache_friendly_mode';
    const SWITCH_ID = 'ovo-cache-mode-switch';
    const TTL_KEY = 'ovo_cache_ttl';
    const TTL_SWITCH_ID = 'ovo-cache-ttl-switch';
    const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    function enabled() {
        try { return localStorage.getItem(STORAGE_KEY) !== '0'; } catch (_) { return true; }
    }

    function setEnabled(value) {
        try { localStorage.setItem(STORAGE_KEY, value ? '1' : '0'); } catch (_) { /* 写不进去就保持默认开 */ }
    }

    // 缓存保留多久：默认 1 小时（写入按 2 倍计价，读取不变），关掉就是 5 分钟（写入 1.25 倍）。
    // 所有断点用同一个档，Anthropic 要求长档断点在短档前面，统一就不会撞上。
    function longTtl() {
        try { return localStorage.getItem(TTL_KEY) !== '5m'; } catch (_) { return true; }
    }

    function cacheMarker() {
        return longTtl() ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
    }

    const pad = n => String(n).padStart(2, '0');

    // 按时区取年月日时分秒；时区无效时退回本机时间。
    function partsIn(date, timeZone) {
        if (timeZone) {
            try {
                const fmt = new Intl.DateTimeFormat('en-US', {
                    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
                    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short'
                });
                const p = {};
                fmt.formatToParts(date).forEach(part => { p[part.type] = part.value; });
                const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
                return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second, wd: p.weekday, offsetMin: Math.round((asUtc - date.getTime()) / 60000) };
            } catch (_) { /* 落到本机时间 */ }
        }
        return {
            y: String(date.getFullYear()), mo: pad(date.getMonth() + 1), d: pad(date.getDate()),
            h: pad(date.getHours()), mi: pad(date.getMinutes()), s: pad(date.getSeconds()),
            wd: WEEKDAYS[date.getDay()], offsetMin: -date.getTimezoneOffset()
        };
    }

    function userTimeZone(chat) {
        return chat && chat.myEnableDynamicTimezone && chat.myTimezone ? chat.myTimezone : '';
    }

    function timeTag(timestamp, chat) {
        const p = partsIn(new Date(Number(timestamp) || Date.now()), userTimeZone(chat));
        const sign = p.offsetMin < 0 ? '-' : '+';
        const abs = Math.abs(p.offsetMin);
        return `<current_time>${p.wd} ${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi}:${p.s} (UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)})</current_time>`;
    }

    // 只给「一串连续用户消息里的最后一条」带时间，避免每个小气泡都挂一个标签。
    function suffixFor(chat, chatType, msg, nextMsg) {
        if (!enabled() || chatType !== 'private' || !msg || msg.role !== 'user') return '';
        if (!msg.timestamp) return '';
        // 发出去时带过时间的那条，之后后面又接上了用户消息（比如马上打了电话、通话内容补进来，
        // 或回复中断后又发了一条），照样带着：拿掉的话这条和上次请求里的不一样，缓存从这里断开
        const original = msg.id && Array.isArray(chat?.history) ? chat.history.find(m => m && m.id === msg.id) : null;
        if (nextMsg && nextMsg.role === 'user' && !msg._cacheTagged && !original?._cacheTagged) return '';
        if (original && !original._cacheTagged) original._cacheTagged = true;
        // 一起听的歌词每秒都在变，放进系统提示词会让整段缓存作废，所以只挂在这次请求的最后一条用户消息后面，不存。
        const listening = !nextMsg && window.OvoMusicTogether ? window.OvoMusicTogether.prompt(chat) : '';
        return `\n\n${msg.cacheEnv ? msg.cacheEnv + '\n' : ''}${timeTag(msg.timestamp, chat)}${listening ? '\n\n' + listening : ''}`;
    }

    // 天气变了才记到这轮最后一条用户消息上；记过的消息不再改。
    function stampEnvironment(chat, historySlice, envText) {
        if (!envText || !chat || !Array.isArray(chat.history)) return false;
        let target = null, at = -1;
        for (let i = historySlice.length - 1; i >= 0; i--) {
            if (historySlice[i] && historySlice[i].role === 'user') { target = historySlice[i]; at = i; break; }
        }
        if (!target || target.cacheEnv) return false;
        // 那条后面他已经回过了（挂电话后的通话记录、主动消息之类没有新的用户消息时）：它早就发过、进过缓存，
        // 这时再往上记天气会把它改掉，缓存从这条断开。天气留到她下一条新消息再记。
        if (historySlice.slice(at + 1).some(m => m && m.role === 'assistant')) return false;
        const original = chat.history.find(m => m.id === target.id);
        if (!original || original.cacheEnv) return false;
        let previous = '';
        for (let i = chat.history.length - 1; i >= 0; i--) {
            if (chat.history[i].cacheEnv) { previous = chat.history[i].cacheEnv; break; }
        }
        if (previous === envText) return false;
        original.cacheEnv = envText;
        target.cacheEnv = envText;
        return true;
    }

    // ---------- 上下文起点 ----------

    function contextStartIndex(chat) {
        const start = chat && chat.contextStart;
        if (!start || !Array.isArray(chat.history)) return -1;
        if (start.id) {
            const byId = chat.history.findIndex(m => m && m.id === start.id);
            if (byId !== -1) return byId;
        }
        const at = Number(start.at) || 0;
        const byTime = chat.history.findIndex(m => m && (Number(m.timestamp) || 0) >= at);
        return byTime === -1 ? chat.history.length : byTime;
    }

    function startMessageId(chat) {
        const index = contextStartIndex(chat);
        return index >= 0 && chat.history[index] ? chat.history[index].id : '';
    }

    // 分隔线画在哪条前面：起点是他的回复时，往前带上这条回复自己的思考和工具调用，
    // 不然思考标签（小苹果）被分隔线隔在上面，和回复分了家。只管画的位置，上下文还是从起点那条算。
    function dividerAnchorId(chat) {
        const index = contextStartIndex(chat);
        const history = chat && chat.history;
        if (index < 0 || !history || !history[index]) return '';
        let i = index;
        if (history[index].role === 'assistant') {
            const leading = m => m && (m.isThinking || m.type === 'mcp_activity' || (typeof m.content === 'string' && m.content.trim().startsWith('<thinking>')));
            while (i > 0 && leading(history[i - 1])) i--;
        }
        return history[i].id || '';
    }

    // 只把分隔线挪到新位置，不重画整个聊天：以前整页重画会丢掉往上加载过的页，画面一下窜到十几轮之前
    function placeDivider(chat) {
        const area = document.getElementById('message-area');
        if (!area || typeof currentChatId === 'undefined' || currentChatId !== chat.id) return;
        const id = chat.contextStart ? dividerAnchorId(chat) : '';
        const message = id ? chat.history.find(m => m && m.id === id) : null;
        const target = message ? [...area.children].find(n => n.dataset && n.dataset.id === id) : null;
        const before = target ? target.getBoundingClientRect().top : null;
        area.querySelectorAll('.ovo-context-start').forEach(n => n.remove());
        if (target) {
            let ref = target;
            const prev = ref.previousElementSibling;
            if (prev && prev.classList.contains('time-divider')) ref = prev;
            const divider = dividerFor(chat, message);
            if (divider) area.insertBefore(divider, ref);
            const after = target.getBoundingClientRect().top;
            if (before != null && after !== before) {
                area.style.scrollBehavior = 'auto';
                area.scrollTop += after - before;
                setTimeout(() => { area.style.scrollBehavior = ''; }, 0);
            }
        }
    }

    async function persist(chat) {
        try { placeDivider(chat); } catch (_) { /* 下次进聊天会重绘 */ }
        try {
            if (typeof saveCharacter === 'function') await saveCharacter(chat.id);
            else if (typeof saveCurrentChat === 'function') await saveCurrentChat();
        } catch (error) { console.warn('[CacheMode] 保存上下文起点失败:', error); }
    }

    function menuItems(chat, message) {
        if (!chat || !message || !Array.isArray(chat.history)) return [];
        const items = [];
        const isStart = startMessageId(chat) === message.id;
        const isNewest = chat.history[chat.history.length - 1] === message;
        if (isStart) {
            items.push({ label: '取消上下文起点', action: async () => {
                delete chat.contextStart;
                await persist(chat);
                if (typeof showToast === 'function') showToast('已取消，恢复按条数滚动');
            } });
        } else {
            items.push({ label: '从这条开始算上下文', action: async () => {
                chat.contextStart = { id: message.id, at: Number(message.timestamp) || Date.now() };
                await persist(chat);
                if (typeof showToast === 'function') showToast('上下文从这条开始，之前的不再发送');
            } });
        }
        if (isNewest) {
            items.push({ label: '清空上下文', action: async () => {
                chat.contextStart = { id: '', at: (Number(message.timestamp) || Date.now()) + 1 };
                await persist(chat);
                if (typeof showToast === 'function') showToast('已清空，下一条消息开始新的上下文');
            } });
        }
        return items;
    }

    // 和计数板一样数：一个气泡不算一轮，同一边连着发的算一轮，你发一轮、他回一轮
    function turnsFromStart(chat) {
        const index = contextStartIndex(chat);
        if (index < 0) return null;
        let turns = 0, side = '', count = 0;
        chat.history.slice(index).forEach(m => {
            if (!m || m.isMomentsActivity || m.isUserNicknameNotice || m.isThinking || (m.role !== 'user' && m.role !== 'assistant')) return;
            count++;
            if (m.role !== side) { turns++; side = m.role; }
        });
        return { turns, count };
    }

    function dividerFor(chat, msg) {
        if (!chat || !msg || !chat.contextStart || dividerAnchorId(chat) !== msg.id) return null;
        const el = document.createElement('div');
        el.className = 'message-wrapper system-notification ovo-context-start';
        el.innerHTML = '<div class="system-notification-bubble" role="button" tabindex="0" style="background-color: transparent; color: #999; font-size: 12px; padding: 2px 8px; cursor: pointer;">—— 上下文从这里开始 ——</div>';
        const bubble = el.firstChild;
        let timer = 0;
        const show = event => {
            event.stopPropagation();
            const r = turnsFromStart(chat);
            if (!r) return;
            bubble.textContent = `—— 上下文从这里开始 · 留了 ${r.turns} 轮（${r.count} 条） ——`;
            clearTimeout(timer);
            timer = setTimeout(() => { bubble.textContent = '—— 上下文从这里开始 ——'; }, 4000);
        };
        bubble.addEventListener('click', show);
        bubble.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); show(event); } });
        return el;
    }

    // ---------- 设置开关（API 设置 → 主模型，插在「时间感知加强」下面） ----------

    function mountSwitch() {
        const existing = document.getElementById(SWITCH_ID);
        if (existing) {
            existing.checked = enabled();
            const ttl = document.getElementById(TTL_SWITCH_ID);
            if (ttl) ttl.checked = longTtl();
            return true;
        }
        const anchor = document.getElementById('time-perception-switch');
        const row = anchor && anchor.closest('.kkt-item');
        if (!row) return false;
        const item = document.createElement('div');
        item.className = 'kkt-item';
        item.innerHTML =
            '<div class="kkt-item-label" style="display:block; min-width:0;">缓存友好模式' +
            '<p class="kkt-item-hint">时间和天气跟着每条消息走，系统提示词不再每轮变化，提示词缓存才能命中</p>' +
            '<p class="kkt-item-hint" id="ovo-cache-diag"></p></div>' +
            '<div class="kkt-item-control"><label class="kkt-switch">' +
            `<input type="checkbox" id="${SWITCH_ID}"><span class="kkt-slider"></span>` +
            '</label></div>';
        row.parentNode.insertBefore(item, row.nextSibling);
        const input = item.querySelector('input');
        input.checked = enabled();
        const diag = item.querySelector('#ovo-cache-diag');
        if (diag) diag.textContent = localStorage.getItem('ovo_cache_diag') || '';
        input.addEventListener('change', () => {
            setEnabled(input.checked);
            if (typeof showToast === 'function') showToast(input.checked ? '已开启缓存友好模式' : '已关闭缓存友好模式');
        });
        mountTtlSwitch(item);
        return true;
    }

    function mountTtlSwitch(afterRow) {
        if (document.getElementById(TTL_SWITCH_ID)) return;
        const item = document.createElement('div');
        item.className = 'kkt-item';
        item.innerHTML =
            '<div class="kkt-item-label" style="display:block; min-width:0;">缓存保留 1 小时' +
            '<p class="kkt-item-hint">关掉是 5 分钟。1 小时档写入贵一点，隔几分钟到一小时再回消息时更省</p></div>' +
            '<div class="kkt-item-control"><label class="kkt-switch">' +
            `<input type="checkbox" id="${TTL_SWITCH_ID}"><span class="kkt-slider"></span>` +
            '</label></div>';
        afterRow.parentNode.insertBefore(item, afterRow.nextSibling);
        const input = item.querySelector('input');
        input.checked = longTtl();
        input.addEventListener('change', () => {
            try { localStorage.setItem(TTL_KEY, input.checked ? '1h' : '5m'); } catch (_) { /* 写不进去就保持默认 1 小时 */ }
            if (typeof showToast === 'function') showToast(input.checked ? '缓存保留 1 小时' : '缓存保留 5 分钟');
        });
        mountNativeSystemSwitch(item);
    }

    const NATIVE_SYSTEM_ID = 'ovo-claude-native-system-switch';
    function mountNativeSystemSwitch(afterRow) {
        if (document.getElementById(NATIVE_SYSTEM_ID)) return;
        const item = document.createElement('div');
        item.className = 'kkt-item';
        item.innerHTML =
            '<div class="kkt-item-label" style="display:block; min-width:0;">Claude 系统提示词放系统位置' +
            '<p class="kkt-item-hint">只对 Claude 原生接口生效。关着：人设、世界书当成对话里第一条消息发；开着：放进 Claude 的系统字段。切换后第一轮缓存要重新写一次</p></div>' +
            '<div class="kkt-item-control"><label class="kkt-switch">' +
            `<input type="checkbox" id="${NATIVE_SYSTEM_ID}"><span class="kkt-slider"></span>` +
            '</label></div>';
        afterRow.parentNode.insertBefore(item, afterRow.nextSibling);
        const input = item.querySelector('input');
        try { input.checked = localStorage.getItem('ovo_claude_native_system') === '1'; } catch (_) { input.checked = false; }
        input.addEventListener('change', () => {
            try { localStorage.setItem('ovo_claude_native_system', input.checked ? '1' : '0'); } catch (_) { /* 写不进去就保持关 */ }
            if (typeof showToast === 'function') showToast(input.checked ? '系统提示词放进系统位置' : '系统提示词按老样子发');
        });
    }

    if (!mountSwitch()) {
        document.addEventListener('DOMContentLoaded', mountSwitch, { once: true });
        window.addEventListener('load', mountSwitch, { once: true });
    }

    // Request messages that come from chat history. Kept out of band so nothing extra is serialized.
    const historyMessages = new WeakSet();
    function markHistory(message) {
        if (message && typeof message === 'object') historyMessages.add(message);
    }
    function isHistory(message) {
        return !!message && typeof message === 'object' && historyMessages.has(message);
    }

    // Anthropic prompt caching: one breakpoint at the end of the system prompt and one at the end of
    // the last chat-history block. Injected triggers and prefills after that point change every turn,
    // so they stay outside the cached prefix.
    // 一起听的歌词每次请求都不一样，挂在最后一条用户消息末尾。断点要打在它前面，
    // 不然这次写进缓存的那段带着歌词，下次同一条消息没歌词了，就永远对不上、命中 0。
    const VOLATILE_MARK = '\n\n<listening_together>';
    function markedParts(part, marker) {
        if (part && part.type === 'text' && typeof part.text === 'string') {
            const at = part.text.indexOf(VOLATILE_MARK);
            if (at > 0) return [{ ...part, text: part.text.slice(0, at), cache_control: marker }, { type: 'text', text: part.text.slice(at) }];
        }
        return [{ ...part, cache_control: marker }];
    }

    // 「系统提示词放系统位置」关着时，人设、世界书是第一条消息开头那一大段（以 [System Instruction] 开头），
    // body.system 是空的，系统那个断点就没打上，只剩聊天末尾一个。改了中间一条回复，前面整段跟着重写。
    // 这里给开头那一大段单独打一个断点：改后面的内容时，至少这一大段还能从缓存读。
    function markLeadingSystemBlock(body, messages, historyMark, marker) {
        const hasSystem = typeof body.system === 'string' ? !!body.system.trim() : Array.isArray(body.system) && body.system.length > 0;
        if (hasSystem) return;
        const first = messages[0];
        if (!first || first.role !== 'user') return;
        if (typeof first.content === 'string') {
            if (!first.content.startsWith('[System Instruction]')) return;
            first.content = [{ type: 'text', text: first.content }];
        }
        if (!Array.isArray(first.content)) return;
        let end = -1;
        for (let i = 0; i < first.content.length; i++) {
            const part = first.content[i];
            if (part && part.type === 'text' && typeof part.text === 'string' && part.text.startsWith('[System Instruction]')) end = i;
            else break;
        }
        if (end < 0) return;
        // 整条第一条消息就是聊天记录末尾那个位置时，后面那个断点已经盖住了，不重复打
        if (historyMark && historyMark.message === 0 && Math.min(historyMark.part, first.content.length - 1) === end) return;
        if (first.content[end].cache_control) return;
        first.content[end] = { ...first.content[end], cache_control: marker };
    }

    // 工具回合后面几轮要在末尾再打一个断点；ovo-oauth 那边自己还会在系统和工具上各打一个，总数不能超过 4，
    // 所以这几轮把开头那一大段的断点让出来（聊天末尾的断点已经把那一段包含在内了）
    function dropLeadingSystemMark(body) {
        const first = body && Array.isArray(body.messages) ? body.messages[0] : null;
        if (!first || !Array.isArray(first.content)) return body;
        first.content = first.content.map(part => {
            if (!part || !part.cache_control || part.type !== 'text' || typeof part.text !== 'string' || !part.text.startsWith('[System Instruction]')) return part;
            const { cache_control: _dropped, ...rest } = part;
            return rest;
        });
        return body;
    }

    function applyAnthropicBreakpoints(body, historyMark) {
        if (!enabled() || !body || typeof body !== 'object') return body;
        if (JSON.stringify(body).includes('"cache_control"')) return body;
        const marker = cacheMarker();
        if (typeof body.system === 'string' && body.system.trim()) {
            body.system = [{ type: 'text', text: body.system, cache_control: marker }];
        } else if (Array.isArray(body.system) && body.system.length) {
            const last = body.system[body.system.length - 1];
            if (last && last.type === 'text') last.cache_control = marker;
        }
        const messages = Array.isArray(body.messages) ? body.messages : [];
        markLeadingSystemBlock(body, messages, historyMark, marker);
        const target = historyMark && messages[historyMark.message];
        if (!target) return body;
        if (typeof target.content === 'string') {
            if (!target.content) return body;
            target.content = [{ type: 'text', text: target.content }];
        }
        if (!Array.isArray(target.content)) return body;
        const index = Math.min(historyMark.part, target.content.length - 1);
        const part = target.content[index];
        if (part && typeof part === 'object' && !(part.type === 'text' && !part.text)) target.content.splice(index, 1, ...markedParts(part, marker));
        return body;
    }

    function historyIndexOf(messages) {
        let index = -1;
        (Array.isArray(messages) ? messages : []).forEach((message, i) => { if (isHistory(message)) index = i; });
        return index;
    }

    function markPart(message) {
        const marker = cacheMarker();
        if (!message) return message;
        if (typeof message.content === 'string') {
            if (!message.content) return message;
            return { ...message, content: markedParts({ type: 'text', text: message.content }, marker) };
        }
        if (!Array.isArray(message.content) || !message.content.length) return message;
        const content = message.content.slice();
        const last = content[content.length - 1];
        if (!last || typeof last !== 'object') return message;
        content.splice(content.length - 1, 1, ...markedParts(last, marker));
        return { ...message, content };
    }

    // 工具回合里每次请求末尾再打一个断点：下一次请求就能从缓存读到上一次的工具结果，
    // 不用每轮把前面的工具往返重新按原价算。最多 4 个断点，满了就不加。
    function markTail(messages, model) {
        if (!enabled() || !Array.isArray(messages) || !messages.length) return messages;
        if (model != null && !/claude|anthropic|opus|sonnet|haiku/i.test(String(model))) return messages;
        const used = (JSON.stringify(messages).match(/"cache_control"/g) || []).length;
        if (used >= 4) return messages;
        const list = messages.slice();
        // 只给你这边的消息（工具结果）打：他那边末尾可能是思考块，不能带断点
        if (list[list.length - 1]?.role === 'assistant') return messages;
        list[list.length - 1] = markPart(list[list.length - 1]);
        return list;
    }

    // OpenAI-format relays in front of Claude accept the same marker on content parts. Only Claude
    // models get it, since other providers may reject unknown fields.
    // When the latest-turn protection moves injected messages in front of the current turn, the
    // last history message sits after text that changes every turn, so the history run before the
    // first injected message gets its own breakpoint too.
    function applyOpenAiBreakpoints(messages, historyIndexes, model) {
        if (!enabled() || !/claude|anthropic|opus|sonnet|haiku/i.test(String(model || ''))) return messages;
        if (!Array.isArray(messages) || JSON.stringify(messages).includes('"cache_control"')) return messages;
        const list = messages.slice();
        // provider 是 claude 时系统提示词已经被改成以 [System Instruction] 开头的 user 消息，照样给它打断点
        const first = list[0];
        const wrappedSystem = first && first.role === 'user' && !isHistory(first) && typeof first.content === 'string' && first.content.startsWith('[System Instruction]');
        if (first && (first.role === 'system' || wrappedSystem)) list[0] = markPart(first);
        [...new Set(historyIndexes || [])].filter(i => i > 0 && list[i]).slice(-2).forEach(i => { list[i] = markPart(list[i]); });
        return list;
    }

    function historyBreakpoints(messages) {
        const list = Array.isArray(messages) ? messages : [];
        const last = historyIndexOf(list);
        if (last < 0) return [];
        const first = list.findIndex(isHistory);
        let runEnd = first;
        while (runEnd + 1 <= last && isHistory(list[runEnd + 1])) runEnd++;
        return runEnd < last ? [runEnd, last] : [last];
    }

    // ---------- 诊断：这次请求和上一次从哪里开始不一样 ----------

    const DIAG_KEY = 'ovo_cache_diag';
    const lastRequests = {};

    function segmentsOf(body) {
        const strip = (key, value) => key === 'cache_control' ? undefined : value;
        // "x" and [{type:'text', text:'x'}] reach Claude as the same tokens, so they compare equal.
        const text = content => {
            if (typeof content === 'string') return content;
            if (Array.isArray(content) && content.every(part => part && part.type === 'text')) return content.map(part => part.text).join('\n');
            return JSON.stringify(content || '', strip);
        };
        const segments = [];
        if (body.tools) segments.push({ label: '工具列表', text: JSON.stringify(body.tools, strip), marked: false });
        if (body.system) segments.push({ label: '系统提示词', text: text(body.system), marked: JSON.stringify(body.system).includes('"cache_control"') });
        const instruction = body.systemInstruction || body.system_instruction;
        if (instruction) segments.push({ label: '系统提示词', text: text(instruction), marked: false });
        (body.messages || body.contents || []).forEach((message, i) => {
            const role = message.role === 'system' ? '系统提示词' : message.role === 'assistant' || message.role === 'model' ? '他的消息' : '你的消息';
            segments.push({ label: `第 ${i + 1} 条（${role}）`, text: `${message.role}:${text(message.content ?? message.parts)}`, marked: JSON.stringify(message).includes('"cache_control"') });
        });
        return segments;
    }

    function snippet(text, at) {
        return String(text || '').slice(Math.max(0, at - 20), at + 30).replace(/\s+/g, ' ');
    }

    // 重新打开 App 后内存里的上一轮没了，存一份每段的指纹，开 App 后第一轮也能看出断在哪
    const PREV_KEY = 'ovo_cache_diag_prev';
    const hashText = text => { let h = 2166136261; const t = String(text || ''); for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + ':' + t.length; };
    function savePrint(chatId, segments) {
        try {
            const all = JSON.parse(localStorage.getItem(PREV_KEY) || '{}');
            all[chatId] = segments.map(seg => ({ label: seg.label, h: hashText(seg.text), marked: seg.marked }));
            const ids = Object.keys(all);
            if (ids.length > 5) ids.slice(0, ids.length - 5).forEach(id => delete all[id]);
            localStorage.setItem(PREV_KEY, JSON.stringify(all));
        } catch (_) {}
    }
    function loadPrint(chatId) {
        try { return (JSON.parse(localStorage.getItem(PREV_KEY) || '{}'))[chatId] || null; } catch (_) { return null; }
    }

    function recordRequest(chatId, body) {
        if (!enabled() || !chatId || !body) return '';
        let report = '';
        try {
            const current = segmentsOf(body);
            const previous = lastRequests[chatId];
            lastRequests[chatId] = current;
            const print = previous ? null : loadPrint(chatId);
            savePrint(chatId, current);
            if (!previous && print) {
                // 只有指纹，能说出断在哪一段，说不出具体哪个字
                const markedEnd = print.reduce((end, seg, i) => seg.marked ? i : end, -1);
                const limit = markedEnd >= 0 ? markedEnd : print.length - 1;
                let index = 0;
                while (index <= limit && current[index] && hashText(current[index].text) === print[index].h) index++;
                report = index > limit
                    ? `（重新打开后的第一轮）上一轮的前缀完整保留（${limit + 1} 段），这一轮应该能命中缓存。`
                    : `（重新打开后的第一轮）缓存从「${print[index].label}」断开，这一段和上次不一样。`;
                localStorage.setItem(DIAG_KEY, report);
                const line = document.getElementById('ovo-cache-diag');
                if (line) line.textContent = report;
                console.log('[OvoCacheMode]', report);
                return report;
            }
            if (!previous) return '';
            const markedEnd = previous.reduce((end, segment, i) => segment.marked ? i : end, -1);
            const limit = markedEnd >= 0 ? markedEnd : previous.length - 1;
            let index = 0;
            while (index <= limit && current[index] && current[index].text === previous[index].text) index++;
            const reached = previous.reduce((end, segment, i) => segment.marked && i < index ? i : end, -1);
            if (index > limit) {
                report = `上一轮的前缀完整保留（${limit + 1} 段），这一轮应该能命中缓存。`;
            } else if (reached >= 0 && markedEnd >= 0 && current[index]?.text !== previous[index]?.text && reached < markedEnd && index > reached) {
                // 顺带写出那条到底哪里变了，方便看是什么改了旧消息
                const before = previous[index], after = current[index];
                let at = 0;
                if (after) while (at < before.text.length && before.text[at] === after.text[at]) at++;
                report = `到「${previous[reached].label}」为止能读缓存，后面从「${before.label}」开始重新算：上次「${snippet(before.text, at)}」，这次「${after ? snippet(after.text, at) : '（没了）'}」`;
            } else {
                const before = previous[index];
                const after = current[index];
                let at = 0;
                if (after) while (at < before.text.length && before.text[at] === after.text[at]) at++;
                report = `缓存从「${before.label}」断开：上次「${snippet(before.text, at)}」，这次「${after ? snippet(after.text, at) : '（没了）'}」`;
            }
            localStorage.setItem(DIAG_KEY, report);
            const line = document.getElementById('ovo-cache-diag');
            if (line) line.textContent = report;
            console.log('[OvoCacheMode]', report);
        } catch (error) {
            console.warn('[OvoCacheMode] diagnostics failed', error);
        }
        return report;
    }

    window.OvoCacheMode = { enabled, longTtl, cacheMarker, markTail, timeTag, suffixFor, stampEnvironment, contextStartIndex, startMessageId, menuItems, dividerFor, turnsFromStart, markHistory, isHistory, historyIndexOf, historyBreakpoints, applyAnthropicBreakpoints, dropLeadingSystemMark, applyOpenAiBreakpoints, recordRequest };
})();
