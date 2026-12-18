// --- 轮数刻度线 ---
// 私聊里从最新往上数，每 50 轮画一根淡桃粉的细线，中间写 50 / 100 / … / 450。
// 轮的数法和计数板「上下文轮数」一样：同一边连着发的算一轮，你发一轮、他回一轮；思考、动态旁白不算。
// 只是界面上的线：不进聊天记录、不进上下文、不保存，换聊天或重画时按当时的记录重新算。
(function () {
    'use strict';

    const MARKS = [50, 100, 150, 200, 250, 300, 350, 400, 450];
    const CLS = 'ovo-turn-mark';

    const counted = m => m && !m.isThinking && !m.isMomentsActivity && !m.isUserNicknameNotice && (m.role === 'user' || m.role === 'assistant');
    const leading = m => m && (m.isThinking || m.type === 'mcp_activity' || (typeof m.content === 'string' && m.content.trim().startsWith('<thinking>')));

    function currentChat() {
        if (typeof currentChatType === 'undefined' || currentChatType !== 'private') return null;
        if (typeof currentChatId === 'undefined' || typeof db === 'undefined' || !db || !Array.isArray(db.characters)) return null;
        return db.characters.find(c => c.id === currentChatId) || null;
    }

    // 每根线画在哪条消息前面：第 N 轮（从最新往上数）里最早那条；是他的回复的话，带上它前面的思考和工具调用
    function anchors(chat) {
        const history = Array.isArray(chat && chat.history) ? chat.history : [];
        const firstOfTurn = {};
        let turns = 0, side = '';
        for (let i = history.length - 1; i >= 0; i--) {
            const m = history[i];
            if (!counted(m)) continue;
            if (m.role !== side) {
                if (turns >= MARKS[MARKS.length - 1]) break;
                turns++;
                side = m.role;
            }
            firstOfTurn[turns] = i;
        }
        const result = [];
        MARKS.forEach(n => {
            let i = firstOfTurn[n];
            if (i == null) return;
            if (history[i].role === 'assistant') while (i > 0 && leading(history[i - 1])) i--;
            if (history[i] && history[i].id) result.push({ n, id: String(history[i].id) });
        });
        return result;
    }

    function buildMark(n) {
        const el = document.createElement('div');
        el.className = CLS;
        el.dataset.turns = String(n);
        el.setAttribute('aria-hidden', 'true');
        el.innerHTML = `<span class="ovo-turn-mark-line"></span><span class="ovo-turn-mark-num">${n}</span><span class="ovo-turn-mark-line"></span>`;
        return el;
    }

    // 线要插在这条消息前面的时间戳、上下文起点线、思考标签之前，不把它们和消息隔开
    function refFor(target) {
        let ref = target;
        let prev = ref.previousElementSibling;
        while (prev && !prev.classList.contains(CLS) && !(prev.dataset && prev.dataset.id) &&
            (prev.classList.contains('time-divider') || prev.classList.contains('ovo-context-start') || prev.classList.contains('ovo-think-wrap'))) {
            ref = prev;
            prev = ref.previousElementSibling;
        }
        return ref;
    }

    function firstVisible(area) {
        const top = area.getBoundingClientRect().top;
        for (const el of area.children) {
            if (el.classList.contains(CLS) || !el.classList.contains('message-wrapper')) continue;
            if (el.getBoundingClientRect().bottom > top) return el;
        }
        return null;
    }

    function injectStyle() {
        if (document.getElementById('ovo-turn-mark-style')) return;
        const style = document.createElement('style');
        style.id = 'ovo-turn-mark-style';
        style.textContent = `
#message-area > .${CLS} { display: flex; align-items: center; gap: 8px; margin: 6px 14px; pointer-events: none; user-select: none; -webkit-user-select: none; }
#message-area > .${CLS} .ovo-turn-mark-line { flex: 1; height: 1px; background: #f5c3b5; }
#message-area > .${CLS} .ovo-turn-mark-num { font-size: 11px; line-height: 1; color: #eda794; letter-spacing: 0.5px; }`;
        document.head.appendChild(style);
    }

    let area = null;
    let observer = null;
    let frame = 0;

    function place() {
        frame = 0;
        if (!area) return;
        const chat = currentChat();
        const existing = new Map();
        area.querySelectorAll(`:scope > .${CLS}`).forEach(el => existing.set(el.dataset.turns, el));
        const wanted = [];
        if (chat) {
            anchors(chat).forEach(({ n, id }) => {
                const target = [...area.children].find(el => el.dataset && el.dataset.id === id && !el.classList.contains(CLS));
                if (target) wanted.push({ n, ref: refFor(target) });
            });
        }
        // 已经在对的位置就不动，免得自己触发自己
        const keep = new Set();
        const todo = [];
        wanted.forEach(w => {
            const el = existing.get(String(w.n));
            if (el && el.nextElementSibling === w.ref) keep.add(el);
            else todo.push(w);
        });
        const stale = [...existing.values()].filter(el => !keep.has(el));
        if (!todo.length && !stale.length) return;

        const anchor = firstVisible(area);
        const before = anchor ? anchor.getBoundingClientRect().top : null;
        observer && observer.disconnect();
        stale.forEach(el => el.remove());
        todo.forEach(w => { if (w.ref.parentNode === area) area.insertBefore(buildMark(w.n), w.ref); });
        if (anchor && anchor.isConnected && before != null) {
            const delta = anchor.getBoundingClientRect().top - before;
            if (delta) {
                area.style.scrollBehavior = 'auto';
                area.scrollTop += delta;
                setTimeout(() => { area.style.scrollBehavior = ''; }, 0);
            }
        }
        observe();
    }

    function schedule() {
        if (!frame) frame = requestAnimationFrame(place);
    }

    // 只在消息真的加了、删了、重画了的时候重新算；翻页器、我们自己的线这些变化不管
    const relevant = node => node.nodeType === 1 && !node.classList.contains(CLS) &&
        (node.classList.contains('message-wrapper') || node.classList.contains('time-divider'));

    function observe() {
        if (!area || !observer) return;
        observer.observe(area, { childList: true });
    }

    function start() {
        area = document.getElementById('message-area');
        if (!area) return false;
        injectStyle();
        observer = new MutationObserver(records => {
            if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(relevant))) schedule();
        });
        observe();
        schedule();
        return true;
    }

    if (!start()) window.addEventListener('DOMContentLoaded', start, { once: true });

    window.OvoTurnMarks = { refresh: schedule, anchors };
})();
