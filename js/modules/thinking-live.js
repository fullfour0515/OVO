// --- 思维链实时展示 ---
// 开关在 菜单 → 思维链 顶部「显示思维链」，存本机 localStorage，不进数据库、不影响请求。
// 开着时：他回复的头像正上方挂一个「 6s」小标签；思考的那会儿秒数在走，旁边小框里思考流式滚动。
// 点标签或小框，从底部弹出一张卡片看全文（没想完会接着往下长）。回完小框收起，只留标签。
// 关着时：所有入口直接返回，聊天表现与原版一致。
(function () {
    'use strict';

    const STORAGE_KEY = 'ovo_thinking_live_enabled';
    const SWITCH_ID = 'ovo-thinking-live-switch';
    const REMOVE_FALLBACK_MS = 20000;

    let tokenSeed = 0;
    const lives = new Map(); // token -> 一次流式请求的思考状态
    const lastSeconds = new Map(); // chatId -> 最近一次思考用时（秒）
    let sheet = null; // 当前弹出的全文卡片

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
        const value = Number(seconds) || 0;
        return `${value > 0 ? Math.max(1, Math.round(value)) : 0}s`;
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
            done: false, el: null, timer: null, raf: 0, removeTimer: null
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

    // ---------- 头像上方的标签 + 思考中的流式小框 ----------

    // 苹果标志（simple-icons，CC0），iOS 上和系统那个一样
    const APPLE_ICON = '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>';

    // 一行：左边头像那一列放标签，右边（只在思考中）放滚动小框
    function buildBlock() {
        const wrap = document.createElement('div');
        wrap.className = 'message-wrapper received ovo-think-wrap';
        wrap.innerHTML =
            '<div class="ovo-think-row">' +
            '<button type="button" class="ovo-think-tag" aria-label="查看思维链">' +
            `<span class="ovo-think-apple">${APPLE_ICON}</span>` +
            '<span class="ovo-think-sec"></span>' +
            '</button>' +
            '<div class="ovo-think-box"><div class="ovo-think-text"></div></div>' +
            '</div>';
        return wrap;
    }

    function setSeconds(wrap, text) {
        const sec = wrap.querySelector('.ovo-think-sec');
        sec.textContent = text || '';
    }

    function buildLiveEl(live) {
        const wrap = buildBlock();
        wrap.classList.add('ovo-think-live', 'is-thinking');
        wrap.dataset.thinkToken = live.token;
        const open = event => {
            event.stopPropagation();
            openSheet(() => liveText(live), () => !live.done && !live.endedAt, () => elapsed(live));
        };
        wrap.querySelector('.ovo-think-tag').addEventListener('click', open);
        wrap.querySelector('.ovo-think-box').addEventListener('click', open);
        return wrap;
    }

    function ensureEl(live) {
        if (!isViewing(live.chatId, live.chatType)) return null;
        if (live.el && live.el.isConnected) return live.el;
        const area = document.getElementById('message-area');
        if (!area) return null;
        const stick = nearBottom(area);
        live.el = buildLiveEl(live);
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
        setSeconds(el, formatSeconds(elapsed(live)));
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
        if (sheet) sheet.refresh();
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
        if (sheet) sheet.refresh();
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

    // 保存下来的标签出现时，顶替同一聊天已想完的小框
    function replaceFinished(chatId) {
        lives.forEach(live => { if ((!chatId || live.chatId === chatId) && live.done) drop(live); });
    }

    function takeMeta(chatId) {
        const seconds = lastSeconds.get(chatId);
        lastSeconds.delete(chatId);
        return seconds ? { thinkingSeconds: seconds } : {};
    }

    // ---------- 回完后留在头像上方的标签 ----------

    function renderSaved(message, content) {
        if (!enabled()) return null;
        const text = stripTags(content);
        if (!text) return null;
        replaceFinished(typeof currentChatId !== 'undefined' ? currentChatId : null);
        const wrap = buildBlock();
        wrap.classList.add('ovo-think-saved');
        wrap._ovoThinkText = text; // 主题要在页面里直接展开思考（仿 Kelivo）时用
        wrap._ovoThinkSeconds = Number(message.thinkingSeconds) || 0;
        wrap.dataset.id = message.id || '';
        const seconds = Number(message.thinkingSeconds) || 0;
        setSeconds(wrap, seconds ? formatSeconds(seconds) : '');
        wrap.querySelector('.ovo-think-tag').addEventListener('click', event => {
            event.stopPropagation();
            openSheet(() => text, () => false, () => seconds);
        });
        return wrap;
    }

    // ---------- 从底部弹出的全文卡片 ----------

    function sheetHost() {
        return document.querySelector('.phone-screen') || document.body;
    }

    // 全文卡片按段落排：空行分段，段与段之间留固定间距（不再用一整行空白）
    function renderParagraphs(el, text) {
        if (el._ovoText === text) return;
        el._ovoText = text;
        const parts = text.replace(/\s+$/, '').split(/\n[ \t\u3000]*\n+/);
        const frag = document.createDocumentFragment();
        parts.forEach(part => {
            const para = document.createElement('p');
            para.className = 'ovo-think-p';
            para.textContent = part.replace(/^\n+/, '');
            frag.appendChild(para);
        });
        el.replaceChildren(frag);
    }

    function openSheet(getText, isLive, getSeconds) {
        closeSheet(true);
        const overlay = document.createElement('div');
        overlay.className = 'ovo-think-overlay';
        if (document.body.classList.contains('night-mode-active')) overlay.classList.add('is-dark');
        overlay.innerHTML =
            '<div class="ovo-think-sheet" role="dialog" aria-modal="true" aria-label="思维链">' +
            '<div class="ovo-think-grab"><span></span></div>' +
            '<div class="ovo-think-sheet-head">' +
            '<div class="ovo-think-sheet-title">思维链</div>' +
            '<button type="button" class="ovo-think-copy" aria-label="复制">' +
            '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15"/></svg>' +
            '</button>' +
            '</div>' +
            '<div class="ovo-think-sheet-body">' +
            `<div class="ovo-think-sheet-sub"><span class="ovo-think-apple">${APPLE_ICON}</span><span class="ovo-think-sheet-meta"></span></div>` +
            '<div class="ovo-think-sheet-text"></div>' +
            '</div>' +
            '</div>';
        const panel = overlay.querySelector('.ovo-think-sheet');
        const body = overlay.querySelector('.ovo-think-sheet-body');
        const textEl = overlay.querySelector('.ovo-think-sheet-text');
        const metaEl = overlay.querySelector('.ovo-think-sheet-meta');

        const state = {
            overlay,
            refresh() {
                const live = isLive();
                const follow = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
                renderParagraphs(textEl, String(getText() || '').replace(/^\s+/, ''));
                const sec = getSeconds();
                metaEl.textContent = live ? `思考中 · ${formatSeconds(sec)}` : (sec ? `思考了 ${formatSeconds(sec)}` : '思考过程');
                overlay.classList.toggle('is-live', live);
                if (live && follow) body.scrollTop = body.scrollHeight;
            }
        };
        state.timer = setInterval(() => { if (isLive()) state.refresh(); }, 1000);

        overlay.addEventListener('click', event => { if (event.target === overlay) closeSheet(); });
        overlay.querySelector('.ovo-think-copy').addEventListener('click', event => {
            event.stopPropagation();
            copyText(String(getText() || '').trim());
        });
        bindDragToClose(overlay.querySelector('.ovo-think-grab'), panel);
        bindDragToClose(overlay.querySelector('.ovo-think-sheet-head'), panel);

        sheetHost().appendChild(overlay);
        sheet = state;
        state.refresh();
        body.scrollTop = isLive() ? body.scrollHeight : 0;
        void overlay.offsetHeight; // 先落到初始位置，再弹上来
        overlay.classList.add('is-open');
    }

    function closeSheet(immediate) {
        if (!sheet) return;
        const { overlay, timer } = sheet;
        clearInterval(timer);
        sheet = null;
        if (immediate) { overlay.remove(); return; }
        overlay.classList.remove('is-open');
        overlay.classList.add('is-closing');
        setTimeout(() => overlay.remove(), 280);
    }

    // 按住顶部往下拉，拉过一截就收起
    function bindDragToClose(handle, panel) {
        let startY = null;
        let dy = 0;
        handle.addEventListener('touchstart', event => {
            startY = event.touches[0].clientY;
            dy = 0;
            panel.style.transition = 'none';
        }, { passive: true });
        handle.addEventListener('touchmove', event => {
            if (startY === null) return;
            dy = Math.max(0, event.touches[0].clientY - startY);
            panel.style.transform = `translateY(${dy}px)`;
        }, { passive: true });
        const release = () => {
            if (startY === null) return;
            startY = null;
            panel.style.transition = '';
            panel.style.transform = '';
            if (dy > 90) closeSheet();
        };
        handle.addEventListener('touchend', release);
        handle.addEventListener('touchcancel', release);
    }

    async function copyText(value) {
        try {
            await navigator.clipboard.writeText(value);
        } catch (_) {
            const area = document.createElement('textarea');
            area.value = value;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            try { document.execCommand('copy'); } catch (__) { /* ignore */ }
            area.remove();
        }
        if (typeof showToast === 'function') showToast('已复制思维链');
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
            '<div class="kkt-item-label">显示思维链<p>回复时头像上方显示思考秒数，想的时候思考边出边滚；点一下从底部弹出全文</p></div>' +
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
        takeMeta, renderSaved, closeSheet
    };
})();
