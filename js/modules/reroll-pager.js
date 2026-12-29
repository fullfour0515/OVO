// 重roll 多版本：每次重新生成前，把当前这版回复（连思考、token 记录一起）存到这一轮用户消息的 _rolls 里，
// 新回复成为新的一版。双击聊天区，每一轮有多个版本的回复，在 token 标签旁边出现「‹ 2/3 ›」，
// 哪一轮都能翻，已经往下聊了也能换回去；翻页器亮着时也能在那一轮回复上左右滑着翻；再双击收起。
// 只有正在显示的那一版留在聊天记录里，所以进上下文的永远是你选中的那一版。
(function () {
    'use strict';

    let on = false;
    let busy = false;

    const clone = value => JSON.parse(JSON.stringify(value));
    const isTurnStart = m => m && (m.role === 'user' || (m.isNodeBoundary && m.nodeAction === 'start'));
    // 停在思考一半的那次也算一版（只有想到一半的思考，没有正文）
    const hasReply = list => list.some(m => m && m.role === 'assistant' && (!m.isThinking || m.stoppedPartial));

    function currentChat() {
        if (typeof db === 'undefined' || typeof currentChatId === 'undefined' || !currentChatId) return null;
        return currentChatType === 'group' ? (db.groups || []).find(g => g.id === currentChatId) : (db.characters || []).find(c => c.id === currentChatId);
    }

    // 这一轮回复的范围：轮首之后，到下一轮开始之前
    function turnEnd(history, index) {
        for (let i = index + 1; i < history.length; i++) if (isTurnStart(history[i])) return i;
        return history.length;
    }

    // 重新生成前调用（_doRegenerate 里，删掉旧回复之前）
    function beforeRegenerate(chat, turnIndex) {
        try {
            const anchor = chat?.history?.[turnIndex];
            if (!anchor) return;
            const live = chat.history.slice(turnIndex + 1, turnEnd(chat.history, turnIndex));
            const rolls = Array.isArray(anchor._rolls) ? anchor._rolls : [];
            const at = Number.isInteger(anchor._rollIndex) && anchor._rollIndex <= rolls.length ? anchor._rollIndex : rolls.length;
            if (hasReply(live)) rolls[at] = clone(live);
            anchor._rolls = rolls;
            anchor._rollIndex = rolls.length; // 新回复占的位置
        } catch (error) {
            console.warn('[OvoReroll] 保存旧版本失败', error);
        }
    }

    // 停在思考一半后直接点「回复」（不是重回）：先把那段半截思考收成一版，新回复占下一个位置
    function stashStopped(chat) {
        const history = chat && chat.history;
        if (!Array.isArray(history)) return false;
        let start = -1;
        for (let i = history.length - 1; i >= 0; i--) if (isTurnStart(history[i])) { start = i; break; }
        if (start < 0) return false;
        const live = history.slice(start + 1);
        if (!live.length || !live.every(m => m && m.stoppedPartial)) return false;
        beforeRegenerate(chat, start);
        history.splice(start + 1);
        return true;
    }

    // 编辑他的某条回复：编辑前把这一轮原样存成一版，编辑后的成为新的一版（排在最后）。
    // 比如 roll 了 5 次，选第 3 版改一下：第 3 版原样留着，改过的变成第 6 版。
    function captureForEdit(chat, messageId) {
        try {
            const history = chat?.history || [];
            const i = history.findIndex(m => m && m.id === messageId);
            const message = history[i];
            if (!message || message.role !== 'assistant' || message.isThinking) return null;
            let a = i;
            while (a >= 0 && !isTurnStart(history[a])) a--;
            if (a < 0) return null;
            const anchor = history[a];
            const live = history.slice(a + 1, turnEnd(history, a));
            if (!hasReply(live)) return null;
            return {
                anchorId: anchor.id,
                live: clone(live),
                hadRolls: Array.isArray(anchor._rolls),
                rolls: Array.isArray(anchor._rolls) ? clone(anchor._rolls) : null,
                rollIndex: anchor._rollIndex
            };
        } catch (error) {
            console.warn('[OvoReroll] 编辑前存原版失败', error);
            return null;
        }
    }

    function keepOriginalOnEdit(chat, snapshot) {
        if (!snapshot) return;
        const anchor = (chat?.history || []).find(m => m && m.id === snapshot.anchorId);
        if (!anchor) return;
        const rolls = Array.isArray(anchor._rolls) ? anchor._rolls : [];
        const at = Number.isInteger(anchor._rollIndex) && anchor._rollIndex <= rolls.length ? anchor._rollIndex : rolls.length;
        rolls[at] = snapshot.live;
        anchor._rolls = rolls;
        anchor._rollIndex = rolls.length; // 改过的这版排在最后
    }

    function undoKeepOriginal(chat, snapshot) {
        if (!snapshot) return;
        const anchor = (chat?.history || []).find(m => m && m.id === snapshot.anchorId);
        if (!anchor) return;
        if (snapshot.hadRolls) anchor._rolls = snapshot.rolls;
        else delete anchor._rolls;
        if (snapshot.rollIndex === undefined) delete anchor._rollIndex;
        else anchor._rollIndex = snapshot.rollIndex;
    }

    function turnState(chat, index) {
        const history = chat?.history || [];
        const anchor = history[index];
        if (!isTurnStart(anchor) || !Array.isArray(anchor._rolls) || !anchor._rolls.length) return null;
        const end = turnEnd(history, index);
        const live = history.slice(index + 1, end);
        const rolls = anchor._rolls;
        const at = Number.isInteger(anchor._rollIndex) ? anchor._rollIndex : rolls.length;
        const total = rolls.length + (at >= rolls.length && hasReply(live) ? 1 : 0);
        if (total < 2) return null;
        return { chat, index, end, anchor, live, rolls, at, total, current: Math.min(at, total - 1) };
    }

    function turns(chat = currentChat()) {
        const list = [];
        const history = chat?.history || [];
        for (let i = 0; i < history.length; i++) {
            if (!history[i]?._rolls) continue;
            const s = turnState(chat, i);
            if (s) list.push(s);
        }
        return list;
    }

    // 翻页先换画面，存盘和列表刷新等翻停了再做：整段聊天写进数据库要把全部记录复制一遍，
    // 以前每翻一下都要等它写完才换画面，所以翻起来卡。
    let pendingSave = null;
    function flushSave() {
        if (!pendingSave) return;
        const { id, type } = pendingSave;
        clearTimeout(pendingSave.timer);
        pendingSave = null;
        const save = type === 'group' ? window.saveGroup : window.saveCharacter;
        Promise.resolve(typeof save === 'function' ? save(id) : (typeof saveData === 'function' ? saveData() : null))
            .catch(error => console.warn('[OvoReroll] 保存失败', error))
            .finally(() => { if (typeof renderChatList === 'function') renderChatList(); });
    }
    function scheduleSave(chat) {
        const type = currentChatType === 'group' ? 'group' : 'private';
        if (pendingSave && (pendingSave.id !== chat.id || pendingSave.type !== type)) flushSave();
        if (pendingSave) clearTimeout(pendingSave.timer);
        pendingSave = { id: chat.id, type, timer: setTimeout(flushSave, 700) };
    }
    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });

    // 底部留白：最后一轮换成短的那版时，页面变短，浏览器会把滚动位置往回夹，整屏往下掉一截。
    // 垫一块空白在最底下，让翻页器能留在原地；有新消息进来或整页重画时自动撤掉。
    function room(area) {
        let spacer = area.querySelector(':scope > .ovo-roll-spacer');
        if (!spacer) {
            spacer = document.createElement('div');
            spacer.className = 'ovo-roll-spacer';
            spacer.setAttribute('aria-hidden', 'true');
            area.appendChild(spacer);
        }
        return spacer;
    }
    function dropSpacer(area) {
        area?.querySelectorAll(':scope > .ovo-roll-spacer').forEach(n => n.remove());
    }

    // 让刚点的那个翻页器停在手指底下：换完版本后，按它原来在屏幕上的高度把滚动补回去
    // 仿 Kelivo 主题：翻页时钉住这一轮的开头（她那条消息），回复往下长短都不让页面上下跳
    const kelivo = () => !!(window.OvoKelivo && window.OvoKelivo.on());
    const anchorEl = (area, anchorId) => area && [...area.querySelectorAll(`.message-wrapper[data-id="${CSS.escape(anchorId)}"]`)].pop();
    function holdTop(anchorId) {
        const area = document.getElementById('message-area');
        if (kelivo()) { const el = anchorEl(area, anchorId); return el ? { el: 'anchor', top: el.getBoundingClientRect().top } : null; }
        const pager = area && area.querySelector(`.ovo-roll-pager[data-anchor="${CSS.escape(anchorId)}"]`);
        return pager ? { el: 'pager', top: pager.getBoundingClientRect().top } : null;
    }
    function holdPager(anchorId, hold) {
        const area = document.getElementById('message-area');
        if (hold && typeof hold === 'object' && hold.el === 'anchor' && window.OvoKelivo?.refresh) window.OvoKelivo.refresh();
        const pager = hold && typeof hold === 'object' && hold.el === 'anchor'
            ? anchorEl(area, anchorId)
            : area && area.querySelector(`.ovo-roll-pager[data-anchor="${CSS.escape(anchorId)}"]`);
        const top = hold && typeof hold === 'object' ? hold.top : hold;
        if (!pager || top == null) return;
        const delta = pager.getBoundingClientRect().top - top;
        if (!delta) return;
        area.style.scrollBehavior = 'auto';
        const old = area.querySelector(':scope > .ovo-roll-spacer');
        const oldRoom = old ? old.offsetHeight : 0;
        // 先算不垫空白时最多能滚到哪
        const want = area.scrollTop + delta;
        const max = area.scrollHeight - oldRoom - area.clientHeight;
        if (want > max) room(area).style.height = `${Math.ceil(want - max)}px`;
        else dropSpacer(area);
        area.scrollTop = want;
        setTimeout(() => { area.style.scrollBehavior = ''; }, 0);
    }

    function switchTo(anchorId, target, pagerTop) {
        if (busy) return;
        if (typeof isGenerating !== 'undefined' && isGenerating) {
            if (typeof showToast === 'function') showToast('正在回复，等它说完再换');
            return;
        }
        const chat = currentChat();
        const index = (chat?.history || []).findIndex(m => m.id === anchorId);
        const s = index >= 0 ? turnState(chat, index) : null;
        if (!s || target < 0 || target >= s.total || target === s.current) return;
        busy = true;
        try {
            const { anchor, live, rolls, at, end } = s;
            if (hasReply(live)) rolls[Math.min(at, rolls.length)] = clone(live);
            if (!rolls[target]) return;
            const dividersBefore = typeof ovoTimeDividerIds === 'function' && typeof ovoDisplayHistory === 'function' ? ovoTimeDividerIds(ovoDisplayHistory(chat)) : null;
            chat.history.splice(index + 1, end - index - 1, ...clone(rolls[target]));
            anchor._rolls = rolls;
            anchor._rollIndex = target;
            if (currentChatType === 'private' && typeof recalculateChatStatus === 'function') recalculateChatStatus(chat);
            if (!swapTurn(chat, anchorId, dividersBefore)) rerenderKeeping(chat, anchorId, index);
            holdPager(anchorId, pagerTop);
            scheduleSave(chat);
        } finally {
            busy = false;
        }
    }

    // 只重画换掉的这一轮：从这一轮的用户消息到下一轮开头，其余气泡原样不动。
    // 以前每翻一下整页（50 条起）全部重建，长气泡多的时候很卡。拿不准的情况返回 false，退回整页重画。
    function swapTurn(chat, anchorId, dividersBefore) {
        if (!dividersBefore || typeof ovoAppendMessageNodes !== 'function') return false;
        const area = document.getElementById('message-area');
        if (!area) return false;
        const display = ovoDisplayHistory(chat);
        const a = display.findIndex(m => m.id === anchorId);
        if (a < 0) return false;
        let b = a + 1;
        while (b < display.length && !isTurnStart(display[b])) b++;
        const dividers = ovoTimeDividerIds(display);
        // 后面的消息要是因为这一轮时间变了而多出或少了时间戳，局部改不干净，整页重画
        for (let i = b + 1; i < display.length; i++) if (dividers.has(display[i]) !== dividersBefore.has(display[i])) return false;

        const children = [...area.children];
        const firstOf = id => children.findIndex(n => n.dataset?.id === id);
        const lastOf = id => { for (let i = children.length - 1; i >= 0; i--) if (children[i].dataset?.id === id) return i; return -1; };
        const isLead = n => n.classList.contains('time-divider') || n.classList.contains('ovo-context-start');
        const isButton = n => n.id === 'load-more-btn' || n.id === 'load-newer-btn' || n.classList.contains('ovo-roll-spacer') || n.classList.contains('ovo-roll-ghost');

        let from = firstOf(anchorId);
        if (from < 0) return false;
        while (from > 0 && isLead(children[from - 1]) && !children[from - 1].dataset?.id) from--;
        let to;
        if (b < display.length) {
            to = lastOf(display[b].id);
            if (to < from) return false;
            const after = children[to + 1];
            if (after && after.classList.contains('independent-summary-wrapper') && !after.dataset?.id) to++;
        } else {
            if (document.getElementById('load-newer-btn')) return false;
            to = children.length - 1;
            while (to >= from && isButton(children[to])) to--;
        }
        if (children.slice(from, to + 1).some(isButton)) return false;

        const fragment = document.createDocumentFragment();
        try {
            for (let i = a; i <= Math.min(b, display.length - 1); i++) ovoAppendMessageNodes(fragment, chat, display, dividers, display[i], i);
        } catch (error) {
            console.warn('[OvoReroll] 局部重画失败，改整页', error);
            return false;
        }
        const find = () => [...area.querySelectorAll(`.message-wrapper[data-id="${CSS.escape(anchorId)}"]`)].pop();
        const before = find()?.getBoundingClientRect().top;
        const next = children[to + 1] || null;
        for (let i = from; i <= to; i++) children[i].remove();
        area.insertBefore(fragment, next);
        const after = find()?.getBoundingClientRect().top;
        if (before != null && after != null && after !== before) {
            area.style.scrollBehavior = 'auto';
            area.scrollTop += after - before;
            setTimeout(() => { area.style.scrollBehavior = ''; }, 0);
        }
        if (typeof ovoLazyPaintOldBubbles === 'function') requestAnimationFrame(ovoLazyPaintOldBubbles);
        decorate();
        return true;
    }

    // 重画聊天，但停在原来的位置：已加载的页数不变，这一轮的用户消息留在屏幕上原来的高度
    function rerenderKeeping(chat, anchorId, index) {
        if (typeof renderMessages !== 'function') return;
        const area = document.getElementById('message-area');
        const find = () => area && [...area.querySelectorAll(`.message-wrapper[data-id="${CSS.escape(anchorId)}"]`)].pop();
        const before = find()?.getBoundingClientRect().top;
        const pageSize = typeof MESSAGES_PER_PAGE !== 'undefined' ? MESSAGES_PER_PAGE : 20;
        const pageOfTurn = Math.floor(Math.max(0, chat.history.length - 1 - index) / pageSize) + 1;
        const pages = Math.max(typeof currentPage !== 'undefined' ? currentPage : 1, pageOfTurn);
        currentPage = 1;
        renderMessages(false, false);
        for (let p = 2; p <= pages; p++) {
            currentPage = p;
            renderMessages(true, false);
        }
        const after = find()?.getBoundingClientRect().top;
        if (area && before != null && after != null) {
            area.style.scrollBehavior = 'auto';
            area.scrollTop += after - before;
            setTimeout(() => { area.style.scrollBehavior = ''; }, 0);
        }
        decorate();
    }

    // ---------- 翻页器（在这一轮最后一个气泡下面） ----------

    // 仿 Kelivo 的翻页：旧的一版拍一张不透明的副本留在原地，换完后副本和新的一版并排成一条，
    // 一起整屏平移（新的一版紧贴在旧版旁边），像左右翻页。delta=+1 下一版（内容往左走），-1 上一版；
    // fromX 是手指已经拖开的距离，接着往下走，剩下的路越短动画越快。
    const FLIP_MS = 280;
    const FLIP_EASE = 'cubic-bezier(.25,.46,.45,.94)';
    function pageFlip(s, delta, fromX) {
        const area = document.getElementById('message-area');
        if (!area || busy) return false;
        if (typeof isGenerating !== 'undefined' && isGenerating) return false;
        const old = turnNodes(area, s);
        if (!old.length) return false;
        const ar = area.getBoundingClientRect();
        const shots = old.map(n => {
            const r = n.getBoundingClientRect();
            const c = n.cloneNode(true);
            c.removeAttribute('data-id');
            c.querySelectorAll('[id]').forEach(e => e.removeAttribute('id'));
            c.querySelectorAll('.ovo-roll-pager').forEach(e => e.remove());
            return { c, top: r.top - ar.top, left: r.left - ar.left - fromX, width: r.width, height: r.height };
        });
        old.forEach(n => { n.style.transition = 'none'; n.style.transform = ''; n.style.opacity = ''; n.style.willChange = ''; });
        switchTo(s.anchor.id, s.current + delta, holdTop(s.anchor.id));
        if (old.some(n => n.isConnected)) return true; // 没换成：原样留着
        const width = area.clientWidth;
        if (getComputedStyle(area).position === 'static') area.style.position = 'relative';
        const layer = document.createElement('div');
        layer.className = 'ovo-roll-ghost';
        layer.setAttribute('aria-hidden', 'true');
        layer.style.cssText = `position:absolute;left:0;top:${area.scrollTop}px;width:100%;height:0;pointer-events:none;z-index:1;`;
        shots.forEach(({ c, top, left, width: w, height }) => {
            c.style.cssText += `;position:absolute;margin:0;top:${top}px;left:${left}px;width:${w}px;height:${height}px;box-sizing:border-box;transition:none;transform:translate3d(${fromX}px,0,0);will-change:transform;`;
            layer.appendChild(c);
        });
        area.appendChild(layer);
        const chat = currentChat();
        const now = turnState(chat, (chat?.history || []).findIndex(m => m.id === s.anchor.id));
        const fresh = now ? turnNodes(area, now) : [];
        fresh.forEach(n => { n.style.transition = 'none'; n.style.transform = `translate3d(${fromX + delta * width}px,0,0)`; n.style.willChange = 'transform'; });
        void area.offsetHeight;
        const ms = Math.round(Math.max(170, FLIP_MS * (1 - Math.min(1, Math.abs(fromX) / width))));
        requestAnimationFrame(() => {
            const go = `transform ${ms}ms ${FLIP_EASE}`;
            layer.querySelectorAll(':scope > *').forEach(c => { c.style.transition = go; c.style.transform = `translate3d(${-delta * width}px,0,0)`; });
            fresh.forEach(n => { n.style.transition = go; n.style.transform = 'translate3d(0,0,0)'; });
        });
        setTimeout(() => {
            layer.remove();
            fresh.forEach(n => { n.style.transition = ''; n.style.transform = ''; n.style.willChange = ''; });
        }, ms + 60);
        return true;
    }

    function makePager(anchorId) {
        const pager = document.createElement('span');
        pager.className = 'ovo-roll-pager';
        pager.dataset.anchor = anchorId;
        const tri = points => `<svg viewBox="0 0 10 12" aria-hidden="true"><polygon points="${points}"/></svg>`;
        pager.innerHTML = `<button type="button" class="ovo-roll-prev" aria-label="上一版">${tri('9,1 9,11 1,6')}</button><span class="ovo-roll-count"></span><button type="button" class="ovo-roll-next" aria-label="下一版">${tri('1,1 1,11 9,6')}</button>`;
        const step = delta => event => {
            event.stopPropagation();
            const chat = currentChat();
            const index = (chat?.history || []).findIndex(m => m.id === pager.dataset.anchor);
            const s = index >= 0 ? turnState(chat, index) : null;
            if (!s) return;
            if (kelivo() && pageFlip(s, delta, 0)) return;
            switchTo(s.anchor.id, s.current + delta, holdTop(s.anchor.id));
        };
        pager.querySelector('.ovo-roll-prev').addEventListener('click', step(-1));
        pager.querySelector('.ovo-roll-next').addEventListener('click', step(1));
        return pager;
    }

    // 这一轮在屏幕上最后一个看得见的气泡。最后一条消息常常是不显示的（状态更新、头像指令之类），
    // 所以从后往前找；有 token 标签的那个优先。
    function rowFor(area, turn) {
        const usable = wrapper => !wrapper.classList.contains('system-notification') && !wrapper.classList.contains('debug-thought-entry') && wrapper.querySelector('.message-bubble-row');
        let fallback = null;
        for (let i = turn.live.length - 1; i >= 0; i--) {
            const message = turn.live[i];
            if (!message?.id || message.role === 'user' || message.isThinking) continue;
            const wrappers = [...area.querySelectorAll(`.message-wrapper[data-id="${CSS.escape(message.id)}"]`)].filter(usable);
            const withTag = wrappers.find(w => w.querySelector('.ovo-token-tag'));
            if (withTag) return withTag.querySelector('.message-bubble-row');
            if (!fallback && wrappers.length) fallback = wrappers[wrappers.length - 1].querySelector('.message-bubble-row');
        }
        return fallback;
    }

    function decorate() {
        const area = document.getElementById('message-area');
        if (!area) return;
        const keep = new Set();
        if (on) {
            for (const s of turns()) {
                const row = rowFor(area, s);
                if (!row) continue;
                // 放在这一轮最后一个气泡下面、靠气泡开头那一侧，自成一行：
                // 气泡再长、token 标签再宽，也不会把它挤出屏幕。
                const next = row.nextElementSibling;
                let pager = area.querySelector(`.ovo-roll-pager[data-anchor="${CSS.escape(s.anchor.id)}"]`) || (next && next.classList.contains('ovo-roll-pager') ? next : null);
                if (!pager) pager = makePager(s.anchor.id);
                pager.dataset.anchor = s.anchor.id;
                // 仿 Kelivo 主题：放进操作栏、省略号右边
                const slot = window.OvoKelivo && window.OvoKelivo.on() && window.OvoKelivo.pagerSlot ? window.OvoKelivo.pagerSlot(row) : null;
                if (slot) {
                    if (pager.parentNode !== slot) slot.appendChild(pager);
                    pager.style.marginLeft = '0';
                } else {
                    if (row.nextElementSibling !== pager) row.after(pager);
                    // 有头像时，往右挪到和气泡开头对齐
                    const bubble = [...row.children].find(c => !c.classList.contains('message-info') && !c.classList.contains('ovo-token-tag'));
                    const offset = bubble ? Math.max(0, Math.round(bubble.getBoundingClientRect().left - row.getBoundingClientRect().left)) : 0;
                    pager.style.marginLeft = `${offset + 2}px`;
                }
                pager.querySelector('.ovo-roll-count').textContent = `${s.current + 1}/${s.total}`;
                pager.querySelector('.ovo-roll-prev').disabled = s.current <= 0;
                pager.querySelector('.ovo-roll-next').disabled = s.current >= s.total - 1;
                keep.add(pager);
            }
        }
        area.querySelectorAll('.ovo-roll-pager').forEach(p => { if (!keep.has(p)) p.remove(); });
    }

    function toggle() {
        on = !on;
        document.body.classList.toggle('ovo-roll-on', on);
        if (!on) dropSpacer(document.getElementById('message-area'));
        decorate();
    }

    // ---------- 双击 ----------

    const IGNORE = 'button, a, img, input, textarea, select, label, video, audio, [contenteditable="true"], .ovo-roll-pager, .ovo-tk-mask, .voice-transcript.active, .voice-translation.active';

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
        // 聊天重画、token 标签补上、新回复出来时，把翻页器重新挂好
        let pending = 0;
        const ours = n => n.nodeType === 1 && (n.classList?.contains('ovo-roll-pager') || n.classList?.contains('ovo-roll-spacer'));
        new MutationObserver(records => {
            // 新消息接在垫的空白后面会隔出一大段空，撤掉空白
            const spacer = area.querySelector(':scope > .ovo-roll-spacer');
            if (spacer && spacer !== area.lastElementChild) spacer.remove();
            if (!on || pending) return;
            if (records.every(r => [...r.addedNodes, ...r.removedNodes].every(ours))) return;
            pending = requestAnimationFrame(() => { pending = 0; decorate(); });
        }).observe(area, { childList: true, subtree: true });
    }

    // ---------- 左右滑动翻页（翻页器亮着的时候） ----------
    // 在有多个版本的那一轮回复上横着滑：跟手走，往左滑够远换下一版、往右换上一版，新的一版从另一边滑进来。
    // 没有下一版时只拉得动一点点，松手弹回。竖着划照常滚动；靠屏幕左边缘起手的留给系统返回手势。

    function turnNodes(area, turn) {
        const ids = new Set(turn.live.map(m => m && m.id).filter(Boolean));
        return [...area.children].filter(n => n.classList.contains('message-wrapper') && ids.has(n.dataset?.id));
    }

    function bindSwipe(area) {
        // 轻推就走：位移过 45px，或松手前那一下速度够快（0.3px/ms，大约一个轻甩）都算翻
        const EDGE = 24, LOCK = 8, GO = 45, FLICK = 0.3;
        let g = null;
        const setX = (nodes, x, ease) => nodes.forEach(n => {
            n.style.transition = ease ? `transform ${ease}ms cubic-bezier(.2,.7,.2,1), opacity ${ease}ms ease` : 'none';
            n.style.transform = x ? `translateX(${x}px)` : '';
            n.style.opacity = x ? String(Math.max(0.35, 1 - Math.abs(x) / (area.clientWidth * 1.2))) : '';
        });
        const clear = nodes => setTimeout(() => nodes.forEach(n => { n.style.transition = ''; n.style.transform = ''; n.style.opacity = ''; }), 0);

        area.addEventListener('touchstart', event => {
            g = null;
            if (!on || busy || event.touches.length !== 1) return;
            const t = event.touches[0];
            if (t.clientX < EDGE) return;
            if (event.target.closest?.('input, textarea, select, [contenteditable="true"], pre, table, .ovo-tk-mask')) return;
            const wrapper = event.target.closest?.('.message-wrapper');
            const pager = event.target.closest?.('.ovo-roll-pager');
            const id = wrapper?.dataset?.id;
            if (!id) return;
            const turn = turns().find(s => pager ? s.anchor.id === pager.dataset.anchor : s.live.some(m => m && m.id === id));
            if (!turn) return;
            g = { x: t.clientX, y: t.clientY, at: Date.now(), turn, nodes: turnNodes(area, turn), dx: 0, lock: '', track: [{ x: t.clientX, at: performance.now() }], frame: 0 };
        }, { passive: true });

        area.addEventListener('touchmove', event => {
            if (!g) return;
            const t = event.touches[0];
            if (!t || event.touches.length !== 1) { const n = g.nodes; setX(n, 0, 180); setTimeout(() => clear(n), 200); g = null; return; }
            const dx = t.clientX - g.x, dy = t.clientY - g.y;
            if (!g.lock) {
                if (Math.hypot(dx, dy) < LOCK) return;
                g.lock = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
                if (g.lock === 'y') { g = null; return; }
                g.nodes.forEach(n => { n.style.willChange = 'transform'; });
            }
            // 不拦默认行为：气泡上有 touch-action: pan-y，横着划浏览器本来就不滚。监听保持 passive，上下翻聊天记录才不用等脚本
            const now = performance.now();
            g.track.push({ x: t.clientX, at: now });
            while (g.track.length > 2 && now - g.track[0].at > 100) g.track.shift();
            const can = dx < 0 ? g.turn.current < g.turn.total - 1 : g.turn.current > 0;
            g.dx = can ? dx : dx * 0.25;
            g.can = can;
            if (!g.frame) g.frame = requestAnimationFrame(() => { if (g) { g.frame = 0; setX(g.nodes, g.dx, 0); } });
        }, { passive: true });

        const end = () => {
            if (!g) return;
            if (!g.lock) { g = null; return; }
            const { nodes, turn, dx, can, track } = g;
            if (g.frame) cancelAnimationFrame(g.frame);
            const first = track[0], last = track[track.length - 1];
            const v = (last.x - first.x) / Math.max(1, last.at - first.at);
            const fast = Math.abs(v) > FLICK && Math.sign(v) === Math.sign(dx) && Math.abs(dx) > 12;
            nodes.forEach(n => { n.style.willChange = ''; });
            g = null;
            if (!can || !(Math.abs(dx) > GO || fast)) { setX(nodes, 0, 200); setTimeout(() => clear(nodes), 220); return; }
            if (typeof isGenerating !== 'undefined' && isGenerating) {
                setX(nodes, 0, 200);
                setTimeout(() => clear(nodes), 220);
                if (typeof showToast === 'function') showToast('正在回复，等它说完再换');
                return;
            }
            const dir = dx < 0 ? -1 : 1;
            if (kelivo() && pageFlip(turn, -dir, dx)) return;
            const width = area.clientWidth;
            setX(nodes, dir * width, 120);
            const pagerTop = holdTop(turn.anchor.id);
            setTimeout(() => {
                switchTo(turn.anchor.id, turn.current - dir, pagerTop);
                // 没换成（数据对不上之类）就把原来那版拉回来
                const stale = nodes.filter(n => n.isConnected);
                if (stale.length) { setX(stale, 0, 200); setTimeout(() => clear(stale), 220); }
                const chat = currentChat();
                const index = (chat?.history || []).findIndex(m => m.id === turn.anchor.id);
                const now = index >= 0 ? turnState(chat, index) : null;
                if (!now) return;
                const fresh = turnNodes(area, now);
                setX(fresh, -dir * width * 0.45, 0);
                fresh.forEach(n => { n.style.opacity = '0'; });
                void area.offsetHeight;
                setX(fresh, 0, 220);
                setTimeout(() => clear(fresh), 240);
            }, 120);
        };
        area.addEventListener('touchend', end, { passive: true });
        area.addEventListener('touchcancel', () => { if (g) { const n = g.nodes; setX(n, 0, 180); setTimeout(() => clear(n), 200); g = null; } }, { passive: true });
    }

    // ---------- 美化里的日夜开关：关是黑色翻页器，开是白色 ----------

    const COLOR_KEY = 'ovoRollPagerWhite';
    function applyColor() {
        let white = false;
        try { white = localStorage.getItem(COLOR_KEY) === '1'; } catch (_) {}
        document.body.classList.toggle('ovo-roll-white', white);
        return white;
    }
    function mountColorSwitch() {
        const tab = document.getElementById('setting-tab-style');
        const group = tab && tab.querySelector('.kkt-group');
        if (!group) return setTimeout(mountColorSwitch, 800);
        if (document.getElementById('setting-roll-pager-white')) return;
        const item = document.createElement('div');
        item.className = 'kkt-item';
        item.innerHTML = '<label class="kkt-item-label" for="setting-roll-pager-white">翻页器夜间模式（白色）</label><div class="kkt-item-control"><label class="kkt-switch"><input type="checkbox" id="setting-roll-pager-white"><span class="kkt-slider"></span></label></div>';
        group.appendChild(item);
        const input = item.querySelector('input');
        input.checked = applyColor();
        input.addEventListener('change', () => {
            try { localStorage.setItem(COLOR_KEY, input.checked ? '1' : '0'); } catch (_) {}
            applyColor();
        });
        // 同一组里再放一个：回复气泡一次全出（response-and-control.js 读 ovoInstantBubbles）
        if (!document.getElementById('setting-instant-bubbles')) {
            const row = document.createElement('div');
            row.className = 'kkt-item';
            row.innerHTML = '<label class="kkt-item-label" for="setting-instant-bubbles">回复气泡一次全出</label><div class="kkt-item-control"><label class="kkt-switch"><input type="checkbox" id="setting-instant-bubbles"><span class="kkt-slider"></span></label></div>';
            group.appendChild(row);
            const box = row.querySelector('input');
            try { box.checked = localStorage.getItem('ovoInstantBubbles') === '1'; } catch (_) {}
            box.addEventListener('change', () => { try { localStorage.setItem('ovoInstantBubbles', box.checked ? '1' : '0'); } catch (_) {} });
        }
    }

    function init() {
        const area = document.getElementById('message-area');
        if (!area) return setTimeout(init, 500);
        applyColor();
        mountColorSwitch();
        if (!document.querySelector('link[href="css/modules/reroll_pager.css"]')) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'css/modules/reroll_pager.css';
            document.head.appendChild(link);
        }
        bindDoubleTap(area);
        bindSwipe(area);
        // 离开聊天室就收起
        const screen = document.getElementById('chat-room-screen');
        if (screen) new MutationObserver(() => { if (on && !screen.classList.contains('active')) toggle(); }).observe(screen, { attributes: true, attributeFilter: ['class'] });
    }

    window.OvoRerollPager = { beforeRegenerate, stashStopped, captureForEdit, keepOriginalOnEdit, undoKeepOriginal, turns, switchTo, toggle, decorate, flushSave };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
