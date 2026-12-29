// 主题可选：仿 Kelivo 的排版。主题在 #chat-room-screen 上写 --ovo-kelivo: on 才生效；没写的主题照旧。
// 他每一轮回复：顶上一行头像 + 名字 + 时间；思考画成「深度思考」卡片，点开在页面里展开；
// 末尾一排操作键（复制、重回能用，朗读、翻译、更多只是图标），token 数挪到这一排右边。
// 只往气泡外面加东西、挪 token 小标签，聊天记录本身不动；换回别的主题会全部收掉。
(function () {
    'use strict';

    const flag = name => {
        const screen = document.getElementById('chat-room-screen');
        return !!screen && getComputedStyle(screen).getPropertyValue(name).trim().replace(/['"]/g, '');
    };
    const on = () => flag('--ovo-kelivo') === 'on';
    // 翻页器「‹ 2/3 ›」放进操作栏、省略号右边（reroll-pager.js 来问）
    function pagerSlot(row) {
        let el = row && row.closest('.message-wrapper');
        while (el && !el.classList.contains('kv-actions')) {
            el = el.nextElementSibling;
            if (el && el.classList.contains('message-wrapper') && el.classList.contains('sent')) return null;
        }
        return el ? el.querySelector('.kv-pager-slot') : null;
    }
    // 重回：记下她那条消息在屏幕上的位置，之后每次重排都把它放回原处；
    // 内容不够长时在最底下垫空白，新回复长出来就慢慢收掉，垫完了就放手
    let hold = null;
    function holdAnchor(id) {
        const area = document.getElementById('message-area');
        const el = area && [...area.querySelectorAll(`.message-wrapper[data-id="${CSS.escape(id)}"]`)].pop();
        hold = el ? { id, top: el.getBoundingClientRect().top, at: Date.now() } : null;
    }
    function releaseHold(area) { hold = null; area.querySelectorAll(':scope > .kv-hold').forEach(n => n.remove()); }
    function applyHold(area) {
        if (!hold) return false;
        const el = [...area.querySelectorAll(`.message-wrapper[data-id="${CSS.escape(hold.id)}"]`)].pop();
        // 她又发了新消息、或者过了很久，就不管了
        let next = el && el.nextElementSibling, newer = false;
        while (next) { if (next.classList.contains('message-wrapper') && next.classList.contains('sent')) { newer = true; break; } next = next.nextElementSibling; }
        if (!el || newer || Date.now() - hold.at > 180000) { releaseHold(area); return false; }
        let pad = area.querySelector(':scope > .kv-hold');
        if (!pad) { pad = document.createElement('div'); pad.className = 'kv-hold'; pad.setAttribute('aria-hidden', 'true'); }
        if (area.lastElementChild !== pad) area.appendChild(pad);
        const oldPad = pad.offsetHeight;
        const want = area.scrollTop + (el.getBoundingClientRect().top - hold.top);
        const max = area.scrollHeight - oldPad - area.clientHeight;
        const need = Math.ceil(want - max);
        if (need > 0) { pad.style.height = `${need}px`; hold.padded = true; }
        else if (hold.padded || Date.now() - hold.at > 1500) releaseHold(area); // 新回复把空白填满了，放手
        else pad.style.height = '0px';
        area.style.scrollBehavior = 'auto';
        area.scrollTop = want;
        // 整页重画会在稍后再「滚到最底」一次，等它滚完再把她那条拉回原位
        const target = hold ? hold.top : el.getBoundingClientRect().top;
        setTimeout(() => {
            if (el.isConnected) { const d = el.getBoundingClientRect().top - target; if (Math.abs(d) > 0.5) area.scrollTop += d; }
            area.style.scrollBehavior = '';
        }, 0);
        return true;
    }
    window.OvoKelivo = { on, pagerSlot, holdAnchor, refresh: () => { const area = document.getElementById('message-area'); if (area) place(area); } };

    const ICON = {
        copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/></svg>',
        redo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.3-4.6L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.3 4.6L20 15.5M20 20v-4.5h-4.5"/></svg>',
        speak: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3l4.5-4v13L7 14.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18.3 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
        translate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 5.5h9M8 3.5v2M10.5 5.5c-.6 3.6-3 6.6-6.5 8M5.8 8.6c1 2 2.7 3.6 4.9 4.6"/><path d="m12.5 20.5 4-9.5 4 9.5M14 17h5"/></svg>',
        more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>',
        bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 17.5h6M10 20.5h4M12 3.5a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2v1h5v-1c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3.5z"/><path d="M12 1v.8M4.2 4.2l.6.6M19.8 4.2l-.6.6M1.5 11h.8M21.7 11h.8"/></svg>',
        chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>'
    };

    function currentChat() {
        if (typeof db === 'undefined' || typeof currentChatId === 'undefined' || !currentChatId) return null;
        return (typeof currentChatType !== 'undefined' && currentChatType === 'group' ? db.groups : db.characters)?.find(c => c.id === currentChatId) || null;
    }
    function messageOf(wrapper) {
        const id = wrapper?.dataset?.id;
        return id ? currentChat()?.history?.find(m => m && m.id === id) || null : null;
    }
    const pad = n => String(n).padStart(2, '0');
    function stamp(ts) {
        const d = new Date(Number(ts) || Date.now());
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
    function toast(text) { if (typeof showToast === 'function') showToast(text); }

    async function copyText(text) {
        try { await navigator.clipboard.writeText(text); return true; } catch (_) {
            const area = document.createElement('textarea');
            area.value = text; area.setAttribute('readonly', ''); area.style.cssText = 'position:fixed;top:-1000px;opacity:0;';
            document.body.appendChild(area); area.select(); area.setSelectionRange(0, text.length);
            let ok = false; try { ok = document.execCommand('copy'); } catch (_) {}
            area.remove(); return ok;
        }
    }

    // 他这一轮：连着的「他那边」的行（思考、工具、气泡、语音都算），碰到她的消息或时间分隔就断
    function rounds(area) {
        const out = [];
        let cur = null;
        for (const el of area.children) {
            if (el.classList.contains('kv-head') || el.classList.contains('kv-actions') || el.classList.contains('kv-typing') || el.classList.contains('kv-hold')) continue;
            // 主题把时间分隔藏起来了，隔着它的两段还算同一轮，不重复头像行
            if (el.classList.contains('time-divider') && getComputedStyle(el).display === 'none') continue;
            const his = el.classList.contains('message-wrapper') && el.classList.contains('received') && !el.classList.contains('system-notification') && el.style.display !== 'none';
            if (his) { (cur ||= []).push(el); continue; }
            if (cur) { out.push(cur); cur = null; }
        }
        if (cur) out.push(cur);
        return out;
    }

    // 头像行单独放在这一轮最前面（不放进第一行里，第一行可能是工具或思考卡片）
    function head(round, keep) {
        const first = round[0];
        let h = first.previousElementSibling;
        if (!h || !h.classList.contains('kv-head')) {
            h = document.createElement('div');
            h.className = 'kv-head';
            h.innerHTML = '<img class="kv-head-avatar" alt=""><div class="kv-head-text"><div class="kv-head-name"></div><div class="kv-head-time"></div></div>';
            first.parentNode.insertBefore(h, first);
        }
        keep.add(h);
        const chat = currentChat();
        const avatar = round.map(w => w.querySelector('.message-avatar')).find(Boolean);
        const src = avatar?.getAttribute('src') || chat?.avatar || '';
        const img = h.querySelector('.kv-head-avatar');
        if (src && img.getAttribute('src') !== src) img.setAttribute('src', src);
        const custom = flag('--kv-name');
        h.querySelector('.kv-head-name').textContent = custom || chat?.realName || chat?.name || '';
        const msg = round.map(messageOf).find(m => m && m.timestamp);
        if (!h.dataset.ts) h.dataset.ts = String(msg?.timestamp || typingSince || Date.now());
        h.querySelector('.kv-head-time').textContent = stamp(msg?.timestamp || Number(h.dataset.ts));
    }

    // ---------- 正在输入：头像行 + 三个点；思考开始流式出来时换成展开的「深度思考」卡片 ----------
    let typingSince = 0;
    function typingOn() {
        const el = document.getElementById('typing-indicator');
        return !!el && el.hasAttribute('data-im-typing') && el.style.display !== 'none' && el.style.display !== '';
    }
    function typing(area) {
        let el = area.querySelector(':scope > .kv-typing');
        const wrappers = [...area.children].filter(n => n.classList.contains('message-wrapper') && !n.classList.contains('system-notification') && n.style.display !== 'none');
        const lastSent = wrappers.map(n => n.classList.contains('sent')).lastIndexOf(true);
        const replied = lastSent >= 0 && wrappers.slice(lastSent + 1).some(n => n.classList.contains('received'));
        if (!typingOn() || replied) {
            el?.remove();
            if (!typingOn()) typingSince = 0;
            return;
        }
        if (!typingSince) typingSince = Date.now();
        if (!el) {
            el = document.createElement('div');
            el.className = 'kv-typing';
            el.innerHTML = '<div class="kv-head"><img class="kv-head-avatar" alt=""><div class="kv-head-text"><div class="kv-head-name"></div><div class="kv-head-time"></div></div></div><div class="kv-dots"><i></i><i></i><i></i></div>';
            const stick = area.scrollHeight - area.scrollTop - area.clientHeight < 160;
            const pad = area.querySelector(':scope > .kv-hold');
            area.insertBefore(el, pad || null);
            if (stick) area.scrollTop = area.scrollHeight;
        } else {
            // 保持在最后（重回时垫的空白除外）；位置对了就别动它，一动三个点的动画就从头来
            const pad = area.querySelector(':scope > .kv-hold');
            const after = el.nextElementSibling;
            if (after && after !== pad) area.insertBefore(el, pad && pad.parentNode === area ? pad : null);
        }
        const chat = currentChat();
        const img = el.querySelector('.kv-head-avatar');
        const src = chat?.avatar || '';
        if (src && img.getAttribute('src') !== src) img.setAttribute('src', src);
        el.querySelector('.kv-head-name').textContent = flag('--kv-name') || chat?.realName || chat?.name || '';
        el.querySelector('.kv-head-time').textContent = stamp(typingSince);
    }

    function liveCard(wrap) {
        if (wrap.querySelector(':scope > .kv-think')) return;
        const card = document.createElement('div');
        card.className = 'kv-think kv-live open';
        card.innerHTML = `<button type="button" class="kv-think-head"><span class="kv-ic">${ICON.bulb}</span><span class="kv-think-title">深度思考</span><span class="kv-chev">${ICON.chevron}</span></button><div class="kv-think-body"></div>`;
        const body = card.querySelector('.kv-think-body');
        const title = card.querySelector('.kv-think-title');
        const started = Date.now();
        card.querySelector('.kv-think-head').addEventListener('click', event => { event.stopPropagation(); card.classList.toggle('open'); });
        const sync = () => {
            const area = document.getElementById('message-area');
            const stick = area && area.scrollHeight - area.scrollTop - area.clientHeight < 160;
            const sec = wrap.querySelector('.ovo-think-sec')?.textContent?.trim() || `${Math.max(1, Math.round((Date.now() - started) / 1000))}s`;
            title.textContent = `深度思考（${sec}）`;
            const lines = String(wrap.querySelector('.ovo-think-text')?.textContent || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
            while (body.children.length > lines.length) body.lastChild.remove();
            lines.forEach((line, i) => {
                let p = body.children[i];
                if (!p) { p = document.createElement('p'); body.appendChild(p); }
                if (p.textContent !== line) p.textContent = line;
            });
            if (stick) area.scrollTop = area.scrollHeight;
        };
        const row = wrap.querySelector('.ovo-think-row') || wrap;
        new MutationObserver(sync).observe(row, { childList: true, subtree: true, characterData: true });
        const tick = setInterval(() => { if (!wrap.isConnected) clearInterval(tick); else sync(); }, 1000);
        wrap.appendChild(card);
        sync();
    }

    function thinkCard(wrap) {
        if (wrap.querySelector(':scope > .kv-think')) return;
        const text = wrap._ovoThinkText || '';
        const secText = wrap.querySelector('.ovo-think-sec')?.textContent?.trim() || (wrap._ovoThinkSeconds ? `${wrap._ovoThinkSeconds}s` : '');
        const card = document.createElement('div');
        card.className = 'kv-think';
        card.innerHTML = `<button type="button" class="kv-think-head"><span class="kv-ic">${ICON.bulb}</span><span class="kv-think-title">深度思考${secText ? `（${secText}）` : ''}</span><span class="kv-chev">${ICON.chevron}</span></button><div class="kv-think-body"></div>`;
        const body = card.querySelector('.kv-think-body');
        String(text).split(/\n{2,}|\n/).map(s => s.trim()).filter(Boolean).forEach(line => {
            const p = document.createElement('p'); p.textContent = line; body.appendChild(p);
        });
        card.querySelector('.kv-think-head').addEventListener('click', event => {
            event.stopPropagation();
            if (!text) { wrap.querySelector('.ovo-think-tag')?.click(); return; } // 没带全文就弹原来的卡片
            card.classList.toggle('open');
        });
        wrap.appendChild(card);
    }

    // 操作栏单独放在这一轮最后面（不放进最后一行里，最后一行可能是语音卡片）
    function actions(round, isLast, keep) {
        const lastEl = round[round.length - 1];
        if (!round.some(w => w.querySelector(':scope > .message-bubble-row'))) return;
        let bar = lastEl.nextElementSibling;
        if (!bar || !bar.classList.contains('kv-actions')) bar = null;
        if (!bar) {
            bar = document.createElement('div');
            bar.className = 'kv-actions';
            bar.innerHTML = ['copy', 'redo', 'speak', 'translate', 'more'].map(k => `<button type="button" class="kv-act kv-act-${k}" aria-label="${k}">${ICON[k]}</button>`).join('') + '<span class="kv-pager-slot"></span><span class="kv-tokens"></span>';
            bar.querySelector('.kv-act-copy').addEventListener('click', async event => {
                event.stopPropagation();
                const lines = currentRound(bar).map(messageOf).filter(m => m && !m.isThinking && m.type !== 'mcp_activity')
                    .map(m => (typeof messageCopyText === 'function' ? messageCopyText(m) : String(m.content || ''))).filter(Boolean);
                if (!lines.length) { toast('这一轮没有可复制的文字'); return; }
                toast(await copyText(lines.join('\n')) ? '已复制' : '复制失败');
            });
            bar.querySelector('.kv-act-redo').addEventListener('click', event => {
                event.stopPropagation();
                if (!bar.classList.contains('kv-latest')) { toast('只有最新一轮能重回'); return; }
                document.getElementById('quick-regenerate-btn')?.click();
            });
            ['speak', 'translate', 'more'].forEach(k => bar.querySelector(`.kv-act-${k}`).addEventListener('click', event => event.stopPropagation()));
            lastEl.parentNode.insertBefore(bar, lastEl.nextSibling);
        }
        keep.add(bar);
        bar.classList.toggle('kv-latest', isLast);
        // token 小标签挪进这一排右边：这一轮里最后一个有标签的那条
        const slot = bar.querySelector('.kv-tokens');
        const tags = round.flatMap(w => [...w.querySelectorAll('.message-bubble-row > .ovo-token-tag')]);
        const tag = tags[tags.length - 1];
        if (tag) { slot.querySelectorAll('.ovo-token-tag').forEach(t => t.remove()); slot.appendChild(tag); }
    }
    function currentRound(bar) {
        const area = document.getElementById('message-area');
        const wrap = bar.previousElementSibling;
        return (area && rounds(area).find(r => r.includes(wrap))) || (wrap ? [wrap] : []);
    }

    // 工具回合里小苹果被挤到「调用：」那行的，先放回思考那一行
    function unsqueeze(area) {
        area.querySelectorAll('.mcp-has-apple > .mcp-call-apple').forEach(tag => {
            const mcp = tag.parentNode;
            const wrap = mcp.nextElementSibling;
            const home = wrap && wrap.classList.contains('ovo-think-saved') && wrap.querySelector('.ovo-think-row');
            if (!home) return;
            tag.classList.remove('mcp-call-apple');
            mcp.classList.remove('mcp-has-apple');
            home.insertBefore(tag, home.firstChild);
            wrap.classList.remove('ovo-think-moved');
        });
    }

    function cleanup(area) {
        area.querySelectorAll('.kv-actions .ovo-token-tag').forEach(tag => {
            const row = [...tag.closest('.kv-actions').previousElementSibling?.parentNode?.children || []].length ? (() => {
                let w = tag.closest('.kv-actions').previousElementSibling;
                while (w && !w.querySelector(':scope > .message-bubble-row')) w = w.previousElementSibling;
                return w && w.querySelector(':scope > .message-bubble-row');
            })() : null;
            if (row) row.appendChild(tag); else tag.remove();
        });
        area.querySelectorAll('.kv-head, .kv-actions, .kv-think').forEach(n => n.remove());
        if (window.OvoCallApple) window.OvoCallApple.squeeze(area);
    }

    // 语音卡片挪到思考（和工具）卡片下面、正文前面，跟 Kelivo 一样；只挪页面上的位置，聊天记录不动
    function voiceUp(area) {
        for (const round of rounds(area)) {
            const cards = round.filter(w => w.classList.contains('ovo-think-saved') || w.classList.contains('mcp-activity-wrapper'));
            if (!cards.length) continue;
            let anchor = cards[cards.length - 1];
            const voices = round.filter(w => w.querySelector(':scope > .message-bubble-row > .voice-bubble') && round.indexOf(w) > round.indexOf(anchor));
            for (const v of voices) {
                if (anchor.nextElementSibling !== v) { anchor.after(v); area._kvMoved = true; }
                anchor = v;
            }
        }
    }

    function place(area) {
        if (!on()) {
            area.querySelector(':scope > .kv-typing')?.remove();
            releaseHold(area);
            area.querySelectorAll('.kv-voice').forEach(w => w.classList.remove('kv-voice'));
            if (area.querySelector('.kv-head, .kv-actions, .kv-think')) cleanup(area);
            if (area._kvMoved) { area._kvMoved = false; if (typeof renderMessages === 'function') renderMessages(false, true); }
            return;
        }
        // 加头像行、操作栏会把内容撑高：原来在底部就留在底部；不在底部就让屏幕上那一条原地不动
        // （iPhone 的 Safari 不会自己补滚动，不补的话页面会往上跳一截）
        const atBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 4;
        let pin = null;
        if (!atBottom) {
            const top = area.getBoundingClientRect().top;
            pin = [...area.children].find(n => n.classList.contains('message-wrapper') && n.getBoundingClientRect().bottom > top);
        }
        const pinTop = pin ? pin.getBoundingClientRect().top : 0;
        unsqueeze(area);
        voiceUp(area);
        typing(area);
        const all = rounds(area);
        const keep = new Set();
        all.forEach((round, i) => {
            head(round, keep);
            round.forEach(w => w.classList.toggle('kv-voice', !!w.querySelector(':scope > .message-bubble-row > .voice-bubble')));
            round.filter(w => w.classList.contains('ovo-think-saved')).forEach(thinkCard);
            round.filter(w => w.classList.contains('ovo-think-live')).forEach(liveCard);
            // 最新一轮：后面没有她的消息了
            let after = round[round.length - 1].nextElementSibling, last = true;
            while (after) { if (after.classList.contains('message-wrapper') && after.classList.contains('sent')) { last = false; break; } after = after.nextElementSibling; }
            actions(round, last && i === all.length - 1, keep);
        });
        area.querySelectorAll(':scope > .kv-head, :scope > .kv-actions').forEach(h => { if (!keep.has(h)) { h.querySelectorAll('.ovo-token-tag').forEach(tag => tag.remove()); h.remove(); } });
        if (applyHold(area)) { /* 重回中：她那条消息钉住 */ }
        else if (atBottom) area.scrollTop = area.scrollHeight;
        else if (pin && pin.isConnected) {
            const d = pin.getBoundingClientRect().top - pinTop;
            if (Math.abs(d) > 0.5) area.scrollTop += d;
        }
        // 已经画出来的翻页器也挪进操作栏
        area.querySelectorAll('.ovo-roll-pager').forEach(pg => {
            if (pg.closest('.kv-pager-slot')) return;
            const slot = pagerSlot(pg.closest('.message-wrapper')?.querySelector(':scope > .message-bubble-row'));
            if (slot) { pg.style.marginLeft = '0'; slot.appendChild(pg); }
        });
    }

    function start() {
        const area = document.getElementById('message-area');
        if (!area) { setTimeout(start, 500); return; }
        let queued = false;
        const run = () => { queued = false; place(area); };
        const queue = () => { if (queued) return; queued = true; (window.requestAnimationFrame || setTimeout)(run); };
        new MutationObserver(list => {
            for (const m of list) {
                if (m.target === area) { queue(); return; }
                for (const n of m.addedNodes) if (n.nodeType === 1 && (n.classList.contains('ovo-token-tag') || n.classList.contains('ovo-think-tag'))) { queue(); return; }
            }
        }).observe(area, { childList: true, subtree: true });
        new MutationObserver(queue).observe(document.head, { childList: true, subtree: true, characterData: true });
        // 她自己上下划了就不再钉住
        const letGo = () => { if (hold) releaseHold(area); };
        area.addEventListener('touchmove', letGo, { passive: true });
        area.addEventListener('wheel', letGo, { passive: true });
        const indicator = document.getElementById('typing-indicator');
        if (indicator) new MutationObserver(queue).observe(indicator, { attributes: true, attributeFilter: ['style', 'data-im-typing'], childList: true, characterData: true, subtree: true });
        place(area);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
