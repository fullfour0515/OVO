// --- 思维链实时展示 ---
// 开关在 菜单 → 思维链 顶部「显示思维链」，存本机 localStorage，不进数据库、不影响请求。
// 开着时：模型思考的那会儿，聊天里冒一个「思考中」小框，思考内容流式滚动；点一下展开全文。
// 回复完成后，小框收成一条「▶ 思维链」，挂在那组回复上面，随时可点开。
// 关着时：所有入口直接返回，聊天表现与原版一致。
(function () {
    'use strict';

    const STORAGE_KEY = 'ovo_thinking_live_enabled';
    const SWITCH_ID = 'ovo-thinking-live-switch';
    const REMOVE_FALLBACK_MS = 20000;

    let tokenSeed = 0;
    const lives = new Map(); // token -> 一次流式请求的思考状态
    const lastSeconds = new Map(); // chatId -> 最近一次思考用时（秒）

    function enabled() {
        try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch (_) { return false; }
    }

    function setEnabled(value) {
        try { localStorage.setItem(STORAGE_KEY, value ? '1' : '0'); } catch (_) { /* 无痕模式等写不进去就算了 */ }
        if (!value) lives.forEach(live => removeLiveEl(live));
    }

    function isViewing(chatId, chatType) {
        const screen = document.getElementById('chat-room-screen');
        if (!screen || !screen.classList.contains('active')) return false;
        if (typeof currentChatId === 'undefined' || currentChatId !== chatId) return false;
        if (chatType && typeof currentChatType !== 'undefined' && currentChatType !== chatType) return false;
        return true;
    }

    function formatSeconds(seconds) {
        const s = Math.max(0, Math.round(seconds || 0));
        if (s < 60) return `${s} 秒`;
        return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
    }

    function stripTags(text) {
        return String(text || '').replace(/^\s*<think(?:ing)?>/i, '').replace(/<\/think(?:ing)?>\s*$/i, '').trim();
    }

    function nearBottom(area) {
        return area.scrollHeight - area.scrollTop - area.clientHeight < 160;
    }

    // ---------- 流式中的小框 ----------

    function begin(chatId, chatType) {
        if (!enabled()) return null;
        const token = `t${++tokenSeed}`;
        lives.set(token, {
            token, chatId, chatType,
            native: '', tagged: '',
            startedAt: 0, endedAt: 0,
            done: false, open: false, el: null, timer: null, raf: 0, removeTimer: null
        });
        return token;
    }

    function liveText(live) {
        return live.native || live.tagged;
    }

    function pushNative(token, delta) {
        const live = token && lives.get(token);
        if (!live || !delta) return;
        if (!live.startedAt) live.startedAt = Date.now();
        live.native += delta;
        schedule(live);
    }

    // 预设思维链（<thinking> 写在正文里）用：传入目前收到的完整正文
    function pushTagged(token, fullResponse) {
        const live = token && lives.get(token);
        if (!live || live.native) return;
        const source = String(fullResponse || '');
        const open = source.match(/<(think(?:ing)?)>/i);
        if (!open) return;
        const afterOpen = source.slice(open.index + open[0].length);
        const closeIndex = afterOpen.search(new RegExp(`</${open[1]}>`, 'i'));
        const text = closeIndex >= 0 ? afterOpen.slice(0, closeIndex) : afterOpen;
        if (!live.startedAt) live.startedAt = Date.now();
        if (closeIndex >= 0 && !live.endedAt) live.endedAt = Date.now();
        if (text === live.tagged) return;
        live.tagged = text;
        schedule(live);
    }

    function schedule(live) {
        if (live.raf) return;
        const run = () => { live.raf = 0; render(live); };
        live.raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 16);
    }

    function buildLiveEl(live) {
        const wrap = buildBlock();
        wrap.classList.add('ovo-think-live', 'is-thinking');
        wrap.dataset.thinkToken = live.token;
        bindToggle(wrap, open => { live.open = open; });
        return wrap;
    }

    function ensureEl(live) {
        if (!isViewing(live.chatId, live.chatType)) return null;
        if (live.el && live.el.isConnected) return live.el;
        const area = document.getElementById('message-area');
        if (!area) return null;
        const stick = nearBottom(area);
        live.el = buildLiveEl(live);
        if (live.open) live.el.classList.add('is-open');
        area.appendChild(live.el);
        if (stick) area.scrollTop = area.scrollHeight;
        if (!live.timer && !live.done) live.timer = setInterval(() => updateHead(live), 1000);
        return live.el;
    }

    function elapsed(live) {
        if (!live.startedAt) return 0;
        return ((live.endedAt || Date.now()) - live.startedAt) / 1000;
    }

    function updateHead(live) {
        const el = live.el;
        if (!el || !el.isConnected) return;
        const thinkingNow = !live.done && !live.endedAt;
        el.classList.toggle('is-thinking', thinkingNow);
        setPillText(el, thinkingNow ? '思考中…' : null, formatSeconds(elapsed(live)));
    }

    function render(live) {
        if (!enabled() || !liveText(live)) return;
        const area = document.getElementById('message-area');
        const stick = area ? nearBottom(area) : false;
        const el = ensureEl(live);
        if (!el) return;
        const box = el.querySelector('.ovo-think-box');
        el.querySelector('.ovo-think-text').textContent = liveText(live).replace(/^\s+/, '');
        box.scrollTop = box.scrollHeight;
        updateHead(live);
        if (stick && area) area.scrollTop = area.scrollHeight;
    }

    function finish(token) {
        const live = token && lives.get(token);
        if (!live) return;
        live.done = true;
        if (live.startedAt && !live.endedAt) live.endedAt = Date.now();
        if (live.timer) { clearInterval(live.timer); live.timer = null; }
        if (live.startedAt) lastSeconds.set(live.chatId, Math.max(1, Math.round(elapsed(live))));
        updateHead(live);
        live.removeTimer = setTimeout(() => drop(live), REMOVE_FALLBACK_MS);
    }

    // 请求失败/中断：直接收掉
    function abort(token) {
        const live = token && lives.get(token);
        if (live) drop(live);
    }

    function removeLiveEl(live) {
        if (live.el && live.el.parentNode) live.el.parentNode.removeChild(live.el);
        live.el = null;
    }

    function drop(live) {
        if (live.timer) clearInterval(live.timer);
        if (live.removeTimer) clearTimeout(live.removeTimer);
        if (live.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(live.raf);
        removeLiveEl(live);
        lives.delete(live.token);
    }

    // 一轮回复整个结束（getAiReply 的 finally），收掉这个聊天已经想完的小框
    function end(chatId) {
        lives.forEach(live => { if (live.chatId === chatId && live.done) drop(live); });
    }

    // 保存下来的「思考过程」条出现时，顶替同一聊天已想完的小框
    function replaceFinished(chatId) {
        let wasOpen = false;
        lives.forEach(live => {
            if ((!chatId || live.chatId === chatId) && live.done) {
                if (live.open) wasOpen = true;
                drop(live);
            }
        });
        return wasOpen;
    }

    function takeMeta(chatId) {
        const seconds = lastSeconds.get(chatId);
        lastSeconds.delete(chatId);
        return seconds ? { thinkingSeconds: seconds } : {};
    }

    // ---------- 小框/思维链条的公共外形 ----------
    // 照聊天气泡的排法：左边留一个头像宽的空位，右边是「▶ 思维链」胶囊 + 灰底正文框。

    const CLOUD_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 17.5h9a4 4 0 0 0 .6-7.96A5.5 5.5 0 0 0 6.6 8.6 4.5 4.5 0 0 0 7.5 17.5z"/><circle cx="6" cy="20.5" r="1"/><circle cx="3.6" cy="22.4" r=".6"/></svg>';

    function buildBlock() {
        const wrap = document.createElement('div');
        wrap.className = 'message-wrapper received ovo-think-wrap';
        wrap.innerHTML =
            '<div class="message-bubble-row">' +
            '<div class="message-info ovo-think-spacer" aria-hidden="true"></div>' +
            '<div class="ovo-think-block">' +
            '<button type="button" class="ovo-think-pill">' +
            '<span class="ovo-think-caret" aria-hidden="true">▶</span>' +
            `<span class="ovo-think-icon" aria-hidden="true">${CLOUD_ICON}</span>` +
            '<span class="ovo-think-label">思维链</span>' +
            '<span class="ovo-think-meta"></span>' +
            '</button>' +
            '<div class="ovo-think-box"><div class="ovo-think-text"></div></div>' +
            '</div>' +
            '</div>';
        return wrap;
    }

    function setPillText(wrap, label, meta) {
        const open = wrap.classList.contains('is-open');
        wrap.querySelector('.ovo-think-label').textContent = label || (open ? '隐藏思维链' : '思维链');
        wrap.querySelector('.ovo-think-meta').textContent = meta ? `· ${meta}` : '';
    }

    // 点胶囊或正文框：展开全文 / 收起
    function bindToggle(wrap, onChange) {
        const toggle = event => {
            event.stopPropagation();
            const open = !wrap.classList.contains('is-open');
            if (event.currentTarget.classList.contains('ovo-think-box') && !open) return; // 已展开时点正文不收起，方便选字
            wrap.classList.toggle('is-open', open);
            if (!wrap.classList.contains('is-thinking')) {
                const label = wrap.querySelector('.ovo-think-label');
                label.textContent = open ? '隐藏思维链' : '思维链';
            }
            onChange(open);
        };
        wrap.querySelector('.ovo-think-pill').addEventListener('click', toggle);
        wrap.querySelector('.ovo-think-box').addEventListener('click', toggle);
    }

    // ---------- 回完后挂在消息上方的「思维链」条 ----------

    const openedIds = new Set(); // 本次打开过的，重绘时保持展开

    function renderSaved(message, content) {
        if (!enabled()) return null;
        const text = stripTags(content);
        if (!text) return null;
        const id = message.id || '';
        if (replaceFinished(typeof currentChatId !== 'undefined' ? currentChatId : null) && id) openedIds.add(id);
        const wrap = buildBlock();
        wrap.classList.add('ovo-think-saved');
        wrap.dataset.id = id;
        if (openedIds.has(id)) wrap.classList.add('is-open');
        wrap.querySelector('.ovo-think-text').textContent = text;
        const seconds = Number(message.thinkingSeconds) || 0;
        setPillText(wrap, null, seconds ? formatSeconds(seconds) : '');
        bindToggle(wrap, open => { if (!id) return; if (open) openedIds.add(id); else openedIds.delete(id); });
        return wrap;
    }

    // ---------- 设置开关（插在 菜单 → 思维链 页顶部） ----------

    function mountSwitch() {
        if (document.getElementById(SWITCH_ID)) {
            document.getElementById(SWITCH_ID).checked = enabled();
            return true;
        }
        const container = document.querySelector('#cot-settings-screen .kkt-settings-container');
        if (!container) return false;
        const group = document.createElement('div');
        group.className = 'kkt-group ovo-think-setting';
        group.innerHTML =
            '<div class="kkt-item">' +
            '<div class="kkt-item-label">显示思维链<p>回复时实时滚动显示思考，点开看全文；回完收成「思考过程」挂在消息上</p></div>' +
            '<div class="kkt-item-control"><label class="kkt-switch">' +
            `<input type="checkbox" id="${SWITCH_ID}"><span class="kkt-slider"></span>` +
            '</label></div>' +
            '</div>';
        container.insertBefore(group, container.firstChild);
        const input = group.querySelector('input');
        input.checked = enabled();
        input.addEventListener('change', () => {
            setEnabled(input.checked);
            if (typeof showToast === 'function') showToast(input.checked ? '已开启思维链显示' : '已关闭思维链显示');
            if (typeof renderMessages === 'function' && typeof currentChatId !== 'undefined' && currentChatId) {
                try { renderMessages(false, true); } catch (_) { /* 下次进聊天会重绘 */ }
            }
        });
        return true;
    }

    // 样式表由这里挂上（不改 index.html 的固定结构）
    (function mountStyles() {
        if (document.querySelector('link[data-ovo-thinking-live]')) return;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'css/modules/thinking_live.css';
        link.dataset.ovoThinkingLive = '';
        document.head.appendChild(link);
    })();

    if (!mountSwitch()) {
        document.addEventListener('DOMContentLoaded', mountSwitch, { once: true });
        window.addEventListener('load', mountSwitch, { once: true });
    }

    window.OvoThinkingLive = {
        enabled, setEnabled,
        begin, pushNative, pushTagged, finish, abort, end,
        takeMeta, renderSaved
    };
})();
