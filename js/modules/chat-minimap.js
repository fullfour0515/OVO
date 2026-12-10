// 聊天地图：整段聊天一行一条的缩略列表 + 关键词搜索，点哪条就跳到聊天窗里那条。
// 几万条也只画屏幕上看得见的那几十行；右边的竖条可以拖着快速翻日期。
// 入口：聊天窗右上角，设置按钮左边的地图图标。
(function () {
    'use strict';

    const ROW = 34;
    let cache = null;      // { key, rows: [...], items: [...] }
    let overlay = null;
    let state = null;

    function currentChat() {
        if (typeof currentChatId === 'undefined' || !currentChatId) return null;
        const list = currentChatType === 'private' ? db.characters : db.groups;
        return (list || []).find(c => c.id === currentChatId) || null;
    }

    function displayList(chat) {
        return typeof ovoDisplayHistory === 'function' ? ovoDisplayHistory(chat) : (chat.history || []);
    }

    const HIDDEN = /^\s*\[(?:system|system-display|avatar-action)[:：]/i;
    function textOf(msg) {
        if (!msg || msg.hiddenFromDisplay || msg.isThinking || msg.isNodeBoundary || msg.type === 'poke') return '';
        let text = typeof msg.content === 'string' ? msg.content : '';
        if (!text && Array.isArray(msg.parts)) text = msg.parts.filter(p => p && p.type === 'text').map(p => p.text || '').join(' ');
        if (!text && Array.isArray(msg.parts) && msg.parts.some(p => p && (p.type === 'image' || p.type === 'image_url'))) return '[图片]';
        text = text.replace(/<thinking>[\s\S]*?<\/thinking>/g, '').trim();
        if (!text || HIDDEN.test(text)) return '';
        let m = text.match(/^\[[^\[\]]*?的(?:消息|语音|声音)[：:]([\s\S]*)\]$/);
        if (m) return m[1].trim();
        m = text.match(/^\[[^\[\]]*?的(表情包|表情|图片|照片|视频|转账|礼物|位置|文件|红包|亲属卡)[：:]?([\s\S]*?)\]$/);
        if (m) return `[${m[1]}]${m[2] ? ' ' + m[2].trim() : ''}`;
        m = text.match(/^\[[^\[\]：:]*?[：:]([\s\S]*)\]$/);
        if (m) return m[1].trim();
        return text;
    }

    function pad(n) { return String(n).padStart(2, '0'); }
    function dayLabel(ts) {
        const d = new Date(ts);
        const w = '日一二三四五六'[d.getDay()];
        return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 星期${w}`;
    }
    function timeLabel(ts) { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
    function monthLabel(ts) { const d = new Date(ts); return `${d.getFullYear()}.${pad(d.getMonth() + 1)}`; }

    function buildCache(chat) {
        const list = displayList(chat);
        const last = list[list.length - 1];
        const key = `${chat.id}|${list.length}|${last ? last.id : ''}`;
        if (cache && cache.key === key) return cache;
        const items = [];
        const rows = [];
        let lastDay = '';
        for (let i = 0; i < list.length; i++) {
            const msg = list[i];
            const text = textOf(msg);
            if (!text) continue;
            const ts = Number(msg.timestamp) || 0;
            const day = ts ? new Date(ts).toDateString() : '';
            if (day !== lastDay) { rows.push({ date: true, ts, label: ts ? dayLabel(ts) : '没有时间' }); lastDay = day; }
            const item = { idx: i, id: msg.id, mine: msg.role === 'user', ts, text: text.replace(/\s+/g, ' '), lower: '' };
            item.lower = item.text.toLowerCase();
            items.push(item);
            rows.push(item);
        }
        cache = { key, rows, items, total: list.length };
        return cache;
    }

    function esc(s) {
        return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function marked(text, q) {
        if (!q) return esc(text);
        const lower = text.toLowerCase();
        let out = '', from = 0, at;
        while ((at = lower.indexOf(q, from)) !== -1) {
            out += esc(text.slice(from, at)) + '<mark>' + esc(text.slice(at, at + q.length)) + '</mark>';
            from = at + q.length;
        }
        return out + esc(text.slice(from));
    }
    function snippet(text, q) {
        if (!q) return text.slice(0, 120);
        const at = text.toLowerCase().indexOf(q);
        if (at <= 14) return text.slice(0, 120);
        return '…' + text.slice(at - 12, at + 108);
    }

    function css() {
        if (document.getElementById('ovo-minimap-style')) return;
        const st = document.createElement('style');
        st.id = 'ovo-minimap-style';
        st.textContent = `
.ovo-mm-overlay{position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.28);display:flex;justify-content:flex-end;}
.ovo-mm-panel{width:min(88%,420px);height:100%;background:#fff;color:#222;display:flex;flex-direction:column;box-shadow:-6px 0 24px rgba(0,0,0,.12);padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);}
.ovo-mm-head{display:flex;align-items:center;gap:8px;padding:12px 12px 8px;}
.ovo-mm-title{font-size:16px;font-weight:600;flex:1;}
.ovo-mm-x{border:none;background:none;font-size:24px;line-height:1;color:#999;padding:0 4px;cursor:pointer;}
.ovo-mm-search{margin:0 12px;display:flex;gap:6px;}
.ovo-mm-search input{flex:1;min-width:0;border:1px solid #e5e5e5;border-radius:10px;padding:8px 10px;font-size:16px;outline:none;background:#f7f7f7;}
.ovo-mm-search input:focus{border-color:#a5c1d6;background:#fff;}
.ovo-mm-info{display:flex;align-items:center;justify-content:space-between;padding:6px 14px;font-size:12px;color:#999;}
.ovo-mm-latest{border:none;background:#f0f4f8;color:#4a7aa0;border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer;}
.ovo-mm-body{flex:1;display:flex;min-height:0;border-top:1px solid #f0f0f0;}
.ovo-mm-list{flex:1;overflow-y:auto;position:relative;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;}
.ovo-mm-row{position:absolute;left:0;right:0;height:${ROW}px;display:flex;align-items:center;gap:8px;padding:0 10px 0 12px;font-size:13px;cursor:pointer;box-sizing:border-box;}
.ovo-mm-row:active{background:#f3f6f9;}
.ovo-mm-row .t{color:#bbb;font-size:11px;flex:none;width:34px;font-variant-numeric:tabular-nums;}
.ovo-mm-row .d{width:7px;height:7px;border-radius:50%;flex:none;background:#c9d6e2;}
.ovo-mm-row.mine .d{background:#f4b6c6;}
.ovo-mm-row .x{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#444;}
.ovo-mm-row.mine .x{color:#8a5a68;}
.ovo-mm-row mark{background:#ffe58a;color:inherit;border-radius:2px;padding:0 1px;}
.ovo-mm-date{position:absolute;left:0;right:0;height:${ROW}px;display:flex;align-items:flex-end;padding:0 12px 5px;font-size:12px;font-weight:600;color:#6b8aa3;box-sizing:border-box;}
.ovo-mm-empty{padding:40px 16px;text-align:center;color:#aaa;font-size:13px;}
.ovo-mm-rail{width:22px;flex:none;position:relative;background:#fafafa;border-left:1px solid #f0f0f0;touch-action:none;cursor:pointer;}
.ovo-mm-tick{position:absolute;left:0;right:0;font-size:9px;color:#b5c3cf;text-align:center;transform:translateY(-50%);pointer-events:none;white-space:nowrap;}
.ovo-mm-thumb{position:absolute;left:3px;right:3px;height:24px;border-radius:6px;background:rgba(165,193,214,.55);transform:translateY(-50%);pointer-events:none;}
.ovo-mm-bubble{position:absolute;right:28px;background:#333;color:#fff;font-size:12px;padding:4px 8px;border-radius:6px;white-space:nowrap;transform:translateY(-50%);pointer-events:none;display:none;}
@keyframes ovoMmFlash{0%,60%{background:rgba(255,229,138,.55);}100%{background:transparent;}}
.ovo-mm-flash{animation:ovoMmFlash 2.2s ease-out;border-radius:8px;}
`;
        document.head.appendChild(st);
    }

    function close() {
        if (overlay) overlay.remove();
        overlay = null; state = null;
    }

    function open() {
        const chat = currentChat();
        if (!chat || !Array.isArray(chat.history)) return;
        css();
        close();
        const data = buildCache(chat);
        overlay = document.createElement('div');
        overlay.className = 'ovo-mm-overlay';
        overlay.innerHTML = `
<div class="ovo-mm-panel" role="dialog" aria-label="聊天地图">
  <div class="ovo-mm-head"><div class="ovo-mm-title">聊天地图</div><button class="ovo-mm-x" type="button" aria-label="关闭">×</button></div>
  <div class="ovo-mm-search"><input type="search" placeholder="搜聊天记录里的字" enterkeyhint="search" autocomplete="off"></div>
  <div class="ovo-mm-info"><span class="ovo-mm-count"></span><button class="ovo-mm-latest" type="button">回到最新</button></div>
  <div class="ovo-mm-body"><div class="ovo-mm-list"><div class="ovo-mm-spacer"></div></div><div class="ovo-mm-rail"><div class="ovo-mm-thumb"></div><div class="ovo-mm-bubble"></div></div></div>
</div>`;
        document.body.appendChild(overlay);
        const panel = overlay.querySelector('.ovo-mm-panel');
        const list = overlay.querySelector('.ovo-mm-list');
        const spacer = overlay.querySelector('.ovo-mm-spacer');
        const input = overlay.querySelector('input');
        const count = overlay.querySelector('.ovo-mm-count');
        const rail = overlay.querySelector('.ovo-mm-rail');
        const thumb = overlay.querySelector('.ovo-mm-thumb');
        const bubble = overlay.querySelector('.ovo-mm-bubble');
        state = { rows: data.rows, q: '', drawn: new Map() };

        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
        overlay.querySelector('.ovo-mm-x').addEventListener('click', close);
        overlay.querySelector('.ovo-mm-latest').addEventListener('click', () => { close(); toLatest(); });

        const draw = () => {
            if (!state) return;
            const top = list.scrollTop, h = list.clientHeight;
            const first = Math.max(0, Math.floor(top / ROW) - 8);
            const last = Math.min(state.rows.length, Math.ceil((top + h) / ROW) + 8);
            for (const [i, node] of state.drawn) if (i < first || i >= last) { node.remove(); state.drawn.delete(i); }
            for (let i = first; i < last; i++) {
                if (state.drawn.has(i)) continue;
                const r = state.rows[i];
                const node = document.createElement('div');
                node.style.top = (i * ROW) + 'px';
                if (r.date) { node.className = 'ovo-mm-date'; node.textContent = r.label; }
                else {
                    node.className = 'ovo-mm-row' + (r.mine ? ' mine' : '');
                    node.dataset.row = i;
                    const body = state.q ? marked(snippet(r.text, state.q), state.q) : esc(r.text.slice(0, 120));
                    node.innerHTML = `<span class="t">${r.ts ? timeLabel(r.ts) : ''}</span><span class="d"></span><span class="x">${body}</span>`;
                }
                spacer.appendChild(node);
                state.drawn.set(i, node);
            }
            const max = Math.max(1, list.scrollHeight - h);
            thumb.style.top = (12 + (rail.clientHeight - 24) * (top / max)) + 'px';
        };

        const ticks = () => {
            rail.querySelectorAll('.ovo-mm-tick').forEach(n => n.remove());
            const rows = state.rows;
            if (rows.length < 60) return;
            const n = Math.max(2, Math.min(8, Math.floor(rail.clientHeight / 70)));
            for (let k = 0; k <= n; k++) {
                const ratio = k / n;
                let i = Math.min(rows.length - 1, Math.floor(ratio * (rows.length - 1)));
                while (i < rows.length - 1 && !rows[i].ts) i++;
                if (!rows[i] || !rows[i].ts) continue;
                const d = new Date(rows[i].ts);
                const tick = document.createElement('div');
                tick.className = 'ovo-mm-tick';
                tick.style.top = (12 + (rail.clientHeight - 24) * ratio) + 'px';
                tick.textContent = `${String(d.getFullYear()).slice(2)}.${d.getMonth() + 1}`;
                rail.appendChild(tick);
            }
        };

        const setRows = (rows, q) => {
            state.rows = rows; state.q = q;
            for (const node of state.drawn.values()) node.remove();
            state.drawn.clear();
            const oldEmpty = spacer.querySelector('.ovo-mm-empty');
            if (oldEmpty) oldEmpty.remove();
            spacer.style.height = (rows.length * ROW) + 'px';
            spacer.style.position = 'relative';
            if (!q) count.textContent = `共 ${data.items.length} 条`;
            if (!rows.length && q) {
                const empty = document.createElement('div');
                empty.className = 'ovo-mm-empty';
                empty.textContent = `没有包含「${input.value.trim()}」的消息`;
                spacer.appendChild(empty);
            }
            ticks();
        };

        let timer = null;
        input.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                const q = input.value.trim().toLowerCase();
                if (!q) { setRows(data.rows, ''); list.scrollTop = list.scrollHeight; draw(); return; }
                const hits = [];
                let lastDay = '';
                for (const it of data.items) {
                    if (it.lower.indexOf(q) === -1) continue;
                    const day = it.ts ? new Date(it.ts).toDateString() : '';
                    if (day !== lastDay) { hits.push({ date: true, ts: it.ts, label: it.ts ? dayLabel(it.ts) : '没有时间' }); lastDay = day; }
                    hits.push(it);
                }
                const realHits = hits.filter(r => !r.date);
                setRows(hits, q);
                count.textContent = realHits.length ? `找到 ${realHits.length} 条` : '没找到';
                list.scrollTop = 0;
                draw();
            }, 180);
        });

        list.addEventListener('scroll', () => requestAnimationFrame(draw), { passive: true });
        list.addEventListener('click', e => {
            const node = e.target.closest('.ovo-mm-row');
            if (!node || !state) return;
            const r = state.rows[Number(node.dataset.row)];
            if (!r) return;
            close();
            jumpTo(r);
        });

        const scrub = e => {
            const rect = rail.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top - 12) / Math.max(1, rect.height - 24)));
            list.scrollTop = ratio * Math.max(0, list.scrollHeight - list.clientHeight);
            draw();
            let i = Math.min(state.rows.length - 1, Math.floor(list.scrollTop / ROW));
            while (i < state.rows.length - 1 && state.rows[i] && !state.rows[i].ts) i++;
            const r = state.rows[i];
            if (r && r.ts) {
                bubble.textContent = monthLabel(r.ts) + '.' + pad(new Date(r.ts).getDate());
                bubble.style.top = (e.clientY - rect.top) + 'px';
                bubble.style.display = 'block';
            }
        };
        rail.addEventListener('pointerdown', e => { rail.setPointerCapture(e.pointerId); scrub(e); });
        rail.addEventListener('pointermove', e => { if (rail.hasPointerCapture(e.pointerId)) scrub(e); });
        const end = () => { bubble.style.display = 'none'; };
        rail.addEventListener('pointerup', end);
        rail.addEventListener('pointercancel', end);

        setRows(data.rows, '');
        requestAnimationFrame(() => {
            list.scrollTop = list.scrollHeight;
            ticks();
            draw();
        });
        panel.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    }

    function toLatest() {
        currentPage = 1;
        renderMessages(false, true);
    }

    function jumpTo(item) {
        const chat = currentChat();
        if (!chat) return;
        const list = displayList(chat);
        let idx = item.idx;
        if (list[idx] !== undefined && item.id && list[idx].id !== item.id) {
            const found = list.findIndex(m => m.id === item.id);
            if (found !== -1) idx = found;
        }
        const pageSize = (typeof MESSAGES_PER_PAGE !== 'undefined') ? MESSAGES_PER_PAGE : 20;
        currentPage = Math.floor((list.length - 1 - idx) / pageSize) + 1;
        renderMessages(false, false);
        const area = document.getElementById('message-area');
        const find = () => {
            if (!area || !item.id) return null;
            return Array.from(area.querySelectorAll('[data-id]')).find(n => n.dataset.id === item.id) || null;
        };
        requestAnimationFrame(() => setTimeout(() => {
            const node = find();
            if (!node) { if (typeof showToast === 'function') showToast('这条在聊天窗里没显示出来'); return; }
            node.classList.remove('ovo-lazy-paint');
            node.style.containIntrinsicSize = '';
            area.style.scrollBehavior = 'auto';
            node.scrollIntoView({ block: 'center' });
            setTimeout(() => { area.style.scrollBehavior = ''; }, 0);
            node.classList.remove('ovo-mm-flash');
            void node.offsetWidth;
            node.classList.add('ovo-mm-flash');
            setTimeout(() => node.classList.remove('ovo-mm-flash'), 2400);
        }, 30));
    }

    function addButton() {
        if (document.getElementById('chat-minimap-btn')) return true;
        const settings = document.getElementById('chat-settings-btn');
        if (!settings || !settings.parentNode) return false;
        const btn = document.createElement('button');
        btn.className = 'action-btn';
        btn.id = 'chat-minimap-btn';
        btn.type = 'button';
        btn.title = '聊天地图';
        btn.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon><line x1="8" y1="2" x2="8" y2="18"></line><line x1="16" y1="6" x2="16" y2="22"></line></svg>';
        btn.addEventListener('click', e => { e.stopPropagation(); open(); });
        settings.parentNode.insertBefore(btn, settings);
        return true;
    }

    function init() {
        if (addButton()) return;
        const mo = new MutationObserver(() => { if (addButton()) mo.disconnect(); });
        mo.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    window.OvoChatMinimap = { open, close, jumpTo, textOf, buildCache: chat => buildCache(chat) };
})();
