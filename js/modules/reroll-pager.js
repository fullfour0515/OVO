// 重roll 多版本：每次重新生成前，把当前这版回复（连思考、token 记录一起）存到这一轮用户消息的 _rolls 里，
// 新回复成为新的一版。双击聊天区域，输入框上方出现「‹ 2/3 ›」，按箭头换版本；再双击收起。
// 只有正在显示的那一版留在聊天记录里，所以进上下文的永远是你选中的那一版。
(function () {
    'use strict';

    const MAX_VERSIONS = 20;
    let pager = null;
    let shown = false;

    const clone = value => JSON.parse(JSON.stringify(value));
    const isTurnStart = m => m && (m.role === 'user' || (m.isNodeBoundary && m.nodeAction === 'start'));
    const hasReply = list => list.some(m => m && m.role === 'assistant' && !m.isThinking);

    function currentChat() {
        if (typeof db === 'undefined' || typeof currentChatId === 'undefined' || !currentChatId) return null;
        return currentChatType === 'group' ? (db.groups || []).find(g => g.id === currentChatId) : (db.characters || []).find(c => c.id === currentChatId);
    }

    function lastTurnIndex(chat) {
        const history = chat?.history || [];
        for (let i = history.length - 1; i >= 0; i--) if (isTurnStart(history[i])) return i;
        return -1;
    }

    // 重新生成前调用（_doRegenerate 里，删掉旧回复之前）
    function beforeRegenerate(chat, turnIndex) {
        try {
            const anchor = chat?.history?.[turnIndex];
            if (!anchor) return;
            const live = chat.history.slice(turnIndex + 1);
            const rolls = Array.isArray(anchor._rolls) ? anchor._rolls : [];
            const at = Number.isInteger(anchor._rollIndex) && anchor._rollIndex <= rolls.length ? anchor._rollIndex : rolls.length;
            if (hasReply(live)) rolls[at] = clone(live);
            while (rolls.length >= MAX_VERSIONS) rolls.shift();
            anchor._rolls = rolls;
            anchor._rollIndex = rolls.length; // 新回复占的位置
        } catch (error) {
            console.warn('[OvoReroll] 保存旧版本失败', error);
        }
    }

    function state(chat = currentChat()) {
        const index = lastTurnIndex(chat);
        if (index < 0) return null;
        const anchor = chat.history[index];
        const live = chat.history.slice(index + 1);
        const rolls = Array.isArray(anchor._rolls) ? anchor._rolls : [];
        const at = Number.isInteger(anchor._rollIndex) ? anchor._rollIndex : rolls.length;
        const liveIsNew = at >= rolls.length;
        const total = rolls.length + (liveIsNew && hasReply(live) ? 1 : 0);
        if (!total) return null;
        return { chat, index, anchor, live, rolls, at, total, current: Math.min(at, total - 1) };
    }

    async function switchTo(target) {
        if (typeof isGenerating !== 'undefined' && isGenerating) {
            if (typeof showToast === 'function') showToast('正在回复，等它说完再换');
            return;
        }
        const s = state();
        if (!s || target < 0 || target >= s.total || target === s.current) return;
        const { chat, index, anchor, live, rolls, at } = s;
        if (hasReply(live)) rolls[Math.min(at, rolls.length)] = clone(live);
        if (!rolls[target]) return;
        chat.history.splice(index + 1, chat.history.length - index - 1, ...clone(rolls[target]));
        anchor._rolls = rolls;
        anchor._rollIndex = target;
        if (currentChatType === 'private' && typeof recalculateChatStatus === 'function') recalculateChatStatus(chat);
        if (typeof saveCurrentChat === 'function') await saveCurrentChat();
        else if (typeof saveData === 'function') await saveData();
        if (typeof renderMessages === 'function') {
            if (typeof currentPage !== 'undefined') currentPage = 1;
            renderMessages(false, true);
        }
        refresh();
    }

    // ---------- 翻页器 ----------

    function build() {
        if (pager) return pager;
        pager = document.createElement('div');
        pager.className = 'ovo-roll-pager';
        pager.innerHTML = '<button type="button" class="ovo-roll-prev" aria-label="上一版">‹</button><span class="ovo-roll-count"></span><button type="button" class="ovo-roll-next" aria-label="下一版">›</button>';
        pager.querySelector('.ovo-roll-prev').addEventListener('click', event => { event.stopPropagation(); const s = state(); if (s) switchTo(s.current - 1); });
        pager.querySelector('.ovo-roll-next').addEventListener('click', event => { event.stopPropagation(); const s = state(); if (s) switchTo(s.current + 1); });
        document.body.appendChild(pager);
        return pager;
    }

    function inChatRoom() {
        const screen = document.getElementById('chat-room-screen');
        return !!(screen && screen.classList.contains('active'));
    }

    function place() {
        if (!pager) return;
        const input = document.querySelector('#chat-room-screen > .chat-input-wrapper');
        const area = document.getElementById('message-area');
        const rect = (input || area)?.getBoundingClientRect();
        if (!rect) return;
        const bottomEdge = input ? rect.top : rect.bottom;
        pager.style.bottom = `${Math.max(12, window.innerHeight - bottomEdge + 12)}px`;
        pager.style.left = `${rect.left + rect.width / 2}px`;
    }

    function refresh() {
        if (!pager) return;
        const s = shown && inChatRoom() ? state() : null;
        if (!s) { pager.classList.remove('visible'); if (!inChatRoom()) shown = false; return; }
        pager.querySelector('.ovo-roll-count').textContent = `${s.current + 1}/${s.total}`;
        pager.querySelector('.ovo-roll-prev').disabled = s.current <= 0;
        pager.querySelector('.ovo-roll-next').disabled = s.current >= s.total - 1;
        place();
        pager.classList.add('visible');
    }

    function toggle() {
        build();
        shown = !shown;
        if (shown && !state()) {
            shown = false;
            return;
        }
        refresh();
    }

    // ---------- 双击 ----------

    const IGNORE = 'button, a, img, input, textarea, select, label, video, audio, [contenteditable="true"], .ovo-roll-pager, .ovo-tk-mask';

    function bindDoubleTap(area) {
        let last = null, start = null, lastTouchAt = 0;
        area.addEventListener('touchstart', event => {
            const t = event.touches[0];
            start = event.touches.length === 1 && t ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
        }, { passive: true });
        area.addEventListener('touchend', event => {
            lastTouchAt = Date.now();
            const t = event.changedTouches[0];
            if (!start || !t || event.target.closest?.(IGNORE)) { start = null; return; }
            const moved = Math.hypot(t.clientX - start.x, t.clientY - start.y);
            const quick = Date.now() - start.at < 300;
            start = null;
            if (moved > 12 || !quick) { last = null; return; }
            const now = Date.now();
            if (last && now - last.at < 320 && Math.hypot(t.clientX - last.x, t.clientY - last.y) < 40) {
                last = null;
                if (event.cancelable) event.preventDefault();
                window.getSelection?.()?.removeAllRanges();
                toggle();
            } else {
                last = { x: t.clientX, y: t.clientY, at: now };
            }
        });
        area.addEventListener('dblclick', event => {
            if (Date.now() - lastTouchAt < 800 || event.target.closest?.(IGNORE)) return;
            window.getSelection?.()?.removeAllRanges();
            toggle();
        });
        let pending = 0;
        new MutationObserver(() => {
            if (!shown || pending) return;
            pending = requestAnimationFrame(() => { pending = 0; refresh(); });
        }).observe(area, { childList: true, subtree: true });
    }

    function init() {
        const area = document.getElementById('message-area');
        if (!area) return setTimeout(init, 500);
        if (!document.querySelector('link[href="css/modules/reroll_pager.css"]')) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'css/modules/reroll_pager.css';
            document.head.appendChild(link);
        }
        bindDoubleTap(area);
        window.addEventListener('resize', () => shown && place());
        window.visualViewport?.addEventListener('resize', () => shown && place());
        // 离开聊天室就收起
        const screen = document.getElementById('chat-room-screen');
        if (screen) new MutationObserver(() => { if (!inChatRoom() && shown) { shown = false; refresh(); } }).observe(screen, { attributes: true, attributeFilter: ['class'] });
    }

    window.OvoRerollPager = { beforeRegenerate, state, switchTo, toggle };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
