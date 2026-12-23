// 回复 token 小标签：每次回复的最后一条气泡旁显示「13.6 tks」（单位千），点开看明细
// （输入里缓存命中多少、输出里思考和回答各多少、首响应、耗时、速度、按官方价算的费用）。
// 数据在回复完成时写到那条消息的 tokenStats 上，跟着聊天记录一起保存。
(function () {
    'use strict';

    // 美元 / 百万 tokens：[输入, 输出, 缓存读取倍率]。缓存写入按 1.25 倍（5 分钟）算。
    const PRICES = [
        [/fable[-_. ]?5[-_. ]?2|mythos[-_. ]?5[-_. ]?2/, 8, 40, 0.025],
        [/fable[-_. ]?5[-_. ]?1|mythos[-_. ]?5[-_. ]?1/, 10, 50, 0.025],
        [/fable[-_. ]?5|mythos[-_. ]?5/, 10, 50, 0.1],
        [/opus[-_. ]?5[-_. ]?5/, 4, 20, 0.05],
        [/opus[-_. ]?(?:5|4[-_. ]?[5-8])(?!\d)/, 5, 25, 0.1],
        [/opus/, 15, 75, 0.1],
        [/sonnet[-_. ]?5[-_. ]?5/, 2, 10, 0.05],
        [/sonnet[-_. ]?5(?!\d)/, 2, 10, 0.1],
        [/sonnet/, 3, 15, 0.1],
        [/haiku[-_. ]?5[-_. ]?5/, 0.1, 0.5, 0.1],
        [/haiku[-_. ]?4/, 1, 5, 0.1],
        [/haiku/, 0.8, 4, 0.1]
    ];

    function priceOf(model) {
        const name = String(model || '').toLowerCase();
        if (!/claude|anthropic|opus|sonnet|haiku|fable|mythos/.test(name)) return null;
        const row = PRICES.find(([pattern]) => pattern.test(name));
        return row ? { input: row[1], output: row[2], read: row[3] } : null;
    }

    function weight(text) {
        if (window.ChatTokenStats?.weight) return window.ChatTokenStats.weight(String(text || ''));
        let n = 0;
        for (const c of String(text || '')) n += /[㐀-鿿]/u.test(c) ? 1.2 : 0.4;
        return n;
    }

    // 回复完成时调用：record 是这次请求的 token 记录，messages 是这次新加的消息。
    function stamp(record, messages) {
        try {
            const list = (messages || []).filter(Boolean);
            // 标签挂在最后一条看得见的回复上：状态更新、头像指令这类不显示的消息跳过
            const hidden = m => m.isStatusUpdate || m.hiddenFromDisplay || /^\s*\[(?:[^\]]*?更新状态为[：:]|avatar-action:|system:|system-display:|系统情景通知：)/.test(typeof m.content === 'string' ? m.content : '');
            const replies = [...list].reverse().filter(m => m.role === 'assistant' && !m.isThinking);
            const target = replies.find(m => !hidden(m)) || replies[0];
            if (!target || !record) return null;
            const usage = record.usage || {};
            const thinkingWeight = list.filter(m => m.isThinking).reduce((n, m) => n + weight(m.content), 0);
            const replyWeight = list.filter(m => !m.isThinking).reduce((n, m) => n + weight(typeof m.content === 'string' ? m.content : ''), 0);
            let input = usage.input, cached = usage.cached || 0;
            const write = usage.cacheWrite || 0;
            if (input != null && cached > input) input = (usage.rawInput || 0) + cached + write;
            const estimated = input == null || usage.output == null;
            if (input == null) input = record.estimatedInput || 0;
            const output = usage.output != null ? usage.output : Math.round(thinkingWeight + replyWeight);
            let thinking = usage.thinking, thinkingEstimated = false;
            if (thinking == null && thinkingWeight > 0) {
                thinking = Math.round(output * thinkingWeight / (thinkingWeight + replyWeight || 1));
                thinkingEstimated = true;
            }
            const sentAt = record.at || Date.now();
            const doneAt = record.doneAt || usage.at || Date.now();
            target.tokenStats = {
                model: record.model || '', input, cached, cacheWrite: write, output,
                thinking: thinking || 0, thinkingEstimated, estimated,
                firstByteMs: record.headersAt ? record.headersAt - sentAt : null,
                firstOutputMs: record.firstOutputAt ? record.firstOutputAt - sentAt : null,
                totalMs: Math.max(0, doneAt - sentAt),
                ...(record.contextTurns ? { contextTurns: record.contextTurns } : {}),
                ...(Array.isArray(record.rounds) && record.rounds.length > 1 ? { rounds: record.rounds } : {}),
                // 组成：最后一次请求里各部分（世界书、人设、工具、附件……）按字数估的占比
                ...(Array.isArray(record.details) && record.details.length ? { breakdown: record.details.filter(d => d && (d.value > 0 || d.key === 'worldBookMissing')).map(d => ({ key: d.key, name: d.name, value: d.value, ...(Array.isArray(d.entries) ? { entries: d.entries.slice(0, 30) } : {}) })) } : {}),
                ...(record.mediaCount ? { mediaCount: record.mediaCount } : {}),
                ...(Array.isArray(record.mediaSources) && record.mediaSources.length ? { mediaSources: record.mediaSources } : {})
            };
            decorate(target);
            return target.tokenStats;
        } catch (error) {
            console.warn('[OvoTokenBadge] stamp failed', error);
            return null;
        }
    }

    function short(n) {
        n = Number(n) || 0;
        return n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n);
    }

    function kilo(n) {
        n = Number(n) || 0;
        return (n / 1000).toFixed(n >= 100000 ? 0 : 1);
    }

    function money(n) {
        return n >= 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(5)}`;
    }

    function currentMessage(id) {
        if (typeof db === 'undefined' || typeof currentChatId === 'undefined') return null;
        const chat = (typeof currentChatType !== 'undefined' && currentChatType === 'group' ? db.groups : db.characters)?.find(c => c.id === currentChatId);
        return chat?.history?.find(m => m.id === id) || null;
    }

    function decorate(message) {
        if (!message?.tokenStats || !message.id) return;
        const area = document.getElementById('message-area');
        if (!area) return;
        const wrapper = area.querySelector(`.message-wrapper[data-id="${CSS.escape(message.id)}"]`);
        if (wrapper) attach(wrapper, message);
    }

    function attach(wrapper, message) {
        const row = wrapper.querySelector('.message-bubble-row') || wrapper;
        if (row.querySelector(':scope > .ovo-token-tag')) return;
        const s = message.tokenStats;
        const tag = document.createElement('button');
        tag.type = 'button';
        tag.className = 'ovo-token-tag';
        // 外面的小标签和 Kelivo 一样显示当前这一次的大小；调工具时取最后一次请求，几次加起来的总数在面板里
        const lastRound = Array.isArray(s.rounds) && s.rounds.length > 1 ? s.rounds[s.rounds.length - 1] : null;
        const shown = lastRound && lastRound.input != null ? (lastRound.input || 0) + (lastRound.output || 0) : (s.input || 0) + (s.output || 0);
        // 外面的小标签写短一点（81.6 tks = 81.6k tokens），长气泡旁边不会被挤
        const text = document.createElement('span');
        text.textContent = `${s.estimated ? '≈' : ''}${kilo(shown)} tks`;
        tag.appendChild(text);
        tag.setAttribute('aria-label', text.textContent);
        tag.addEventListener('click', event => { event.stopPropagation(); open(message); });
        row.appendChild(tag);
    }

    function bar(parts) {
        const total = parts.reduce((n, p) => n + p.value, 0) || 1;
        return `<div class="ovo-tk-bar">${parts.filter(p => p.value > 0).map(p => `<span class="${p.cls}" style="width:${(p.value / total * 100).toFixed(2)}%"></span>`).join('')}</div>`;
    }

    function line(label, value, cls = '', note = '') {
        return `<div class="ovo-tk-line">${cls ? `<i class="${cls}"></i>` : ''}<span>${label}${note ? ` <em>${note}</em>` : ''}</span><b>${value}</b></div>`;
    }

    function seconds(ms) { return ms == null ? '—' : `${(ms / 1000).toFixed(2)}s`; }

    // 上下文：这一轮最后一次请求的大小（Kelivo 显示的也是这个）；调工具时「输入」是几次请求加起来的
    function contextSection(s) {
        const lastRound = Array.isArray(s.rounds) && s.rounds.length > 1 ? s.rounds[s.rounds.length - 1] : null;
        const size = lastRound ? lastRound.input : s.input;
        const rows = [];
        if (s.contextTurns) rows.push(line('上下文轮数', `${s.contextTurns} 轮`));
        if (size) rows.push(line('上下文大小', Number(size).toLocaleString(), '', lastRound ? '最后一次请求' : ''));
        return rows.length ? `<div class="ovo-tk-section">${rows.join('')}</div>` : '';
    }

    // 调工具的回复是好几次请求加起来的，逐次列出来，看清楚钱花在哪一次
    function rounds(s) {
        if (!Array.isArray(s.rounds) || s.rounds.length < 2) return '';
        const rows = s.rounds.map((r, i) => {
            const parts = [];
            if (r.cached) parts.push(`命中 ${short(r.cached)}${r.input ? `（${Math.round(r.cached / r.input * 100)}%）` : ''}`);
            else if (r.input) parts.push('没命中');
            if (r.cacheWrite) parts.push(`写入 ${short(r.cacheWrite)}`);
            const value = r.input == null ? '—' : `${short((r.input || 0) + (r.output || 0))}`;
            return line(`第 ${i + 1} 次`, value, '', parts.join(' · '));
        }).join('');
        return `<div class="ovo-tk-section">${line('请求次数', `${s.rounds.length} 次`)}<div class="ovo-tk-note">调工具时每次都要带着整段对话再发一遍，上面的「输入」是这几次加起来的，按次计费</div>${rows}</div>`;
    }

    // 组成：她最常看的几项固定列出来（没有也显示 0），其余按大小排在后面，太小的并成「其他」
    const PINNED = [['worldBook', '世界书'], ['charPersona', '角色人设'], ['userPersona', '你的人设'], ['toolDefs', '工具定义（挂载）'], ['toolCalls', '工具调用与返回'], ['media', '附件（图片等）']];
    function composition(s) {
        const items = Array.isArray(s.breakdown) ? s.breakdown.filter(d => d && d.value > 0 && d.key !== 'worldBookMissing') : [];
        if (!items.length) return '';
        const lastRound = Array.isArray(s.rounds) && s.rounds.length > 1 ? s.rounds[s.rounds.length - 1] : null;
        const actual = lastRound ? lastRound.input : (s.estimated ? null : s.input);
        const media = items.filter(d => d.key === 'media').reduce((n, d) => n + d.value, 0);
        const text = items.filter(d => d.key !== 'media').reduce((n, d) => n + d.value, 0);
        // 世界书条目是逐条按词符算的，她核对过是准的，这一项不摊；实际输入多出来的差额只摊到其余文字上
        const wbRaw = items.filter(d => d.key === 'worldBook').reduce((n, d) => n + d.value, 0);
        // 人设、系统规则这些固定的项按本机估的原样显示，不跟着别的内容变；差额只摊到对话历史、工具返回、协议开销这些会变的内容上。
        // 会变的内容放不下差额（比如实际比固定项加起来还少）时，退回旧做法：除世界书外按同一比例摊。
        const FLOATING = new Set(['shortTermMemory', 'toolCalls', 'framing', 'extra']);
        const floating = items.filter(d => FLOATING.has(d.key)).reduce((n, d) => n + d.value, 0);
        const fixed = text - floating;
        const others = text - wbRaw;
        const absorb = actual != null && floating > 0 && actual > media + fixed;
        const scaled = absorb || (actual != null && actual > media + wbRaw && others > 0);
        const factor = absorb ? (actual - media - fixed) / floating : scaled ? (actual - media - wbRaw) / others : 1;
        const value = d => d.key === 'media' || d.key === 'worldBook' || (absorb && !FLOATING.has(d.key)) ? d.value : Math.round(d.value * factor);
        const sum = key => items.filter(d => d.key === key).reduce((n, d) => n + value(d), 0);
        const rows = PINNED.map(([key, name]) => ({ key, name, value: sum(key) }));
        const old = sum('tools');
        if (old) rows.splice(5, 0, { key: 'tools', name: '工具定义与结果', value: old });
        const pinnedKeys = new Set([...PINNED.map(p => p[0]), 'tools']);
        const rest = items.filter(d => !pinnedKeys.has(d.key)).map(d => ({ key: d.key, name: d.name || d.key, value: value(d) })).sort((a, b) => b.value - a.value);
        const total = rows.concat(rest).reduce((n, d) => n + d.value, 0) || 1;
        const small = rest.filter(d => d.value / total < 0.01);
        const shown = rest.filter(d => d.value / total >= 0.01);
        if (small.length) shown.push({ key: 'other', name: '其他', value: small.reduce((n, d) => n + d.value, 0) });
        const all = rows.concat(shown);
        let shade = 0;
        const cls = all.map(d => d.value > 0 ? `c${Math.min(shade++, 7)}` : '');
        const pct = v => v ? ` · ${Math.max(1, Math.round(v / total * 100))}%` : '';
        const label = d => d.key === 'media' && s.mediaCount ? `${d.name} ${s.mediaCount} 个` : d.name;
        const note = absorb ? '人设、规则、世界书等固定项按本机原样算；和实际输入的差额算进对话历史等会变的内容里，图片按尺寸估，都是大概数' : scaled ? '世界书按条目原样算；其余几项按比例摊到实际输入上，图片按尺寸估，都是大概数' : actual != null ? '按词符估的，图片按尺寸估，都是大概数' : '接口没回传这次的用量，按词符估的';
        const esc = v => String(v || '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
        const when = t => { if (!t) return ''; const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
        const kind = m => m.mcp ? '工具返回的图' : m.sticker ? '表情包' : m.role === 'assistant' ? '他发的图' : '图片';
        const sources = Array.isArray(s.mediaSources) && s.mediaSources.length
            ? `<div class="ovo-tk-media">${s.mediaSources.map(m => `<div class="ovo-tk-media-row"${m.id ? ` data-msg-id="${esc(m.id)}"` : ''}><span>${esc(when(m.at))} · ${kind(m)}${m.count > 1 ? ` ×${m.count}` : ''}</span><em>${esc(m.preview || '（没有文字）')}</em></div>`).join('')}<div class="ovo-tk-note">附件来自上面这几条，点一下跳过去</div></div>`
            : '';
        return `<div class="ovo-tk-section ovo-tk-mix">${line('组成', `≈${total.toLocaleString()}`, '', lastRound ? '最后一次请求' : '')}
            ${bar(all.map((d, i) => ({ cls: cls[i], value: d.value })))}
            ${all.map((d, i) => { const row = line(label(d), `${d.value ? '≈' : ''}${d.value.toLocaleString()}`, cls[i] || 'c-none', pct(d.value).slice(3)); return d.key === 'worldBook' ? row.replace('<div class="ovo-tk-line">', '<div class="ovo-tk-line ovo-tk-tap" data-tk-detail="worldBook">') + `<div class="ovo-tk-entries" hidden>${worldBookEntries(s, esc, d.value)}</div>` : row; }).join('')}
            ${sources}
            <div class="ovo-tk-note">${note}</div></div>`;
    }

    // 点「世界书」展开：这次认出来的条目各占多少，和开着但没在发出去的内容里原样认出来的条目
    // 条目是逐条算的词符数，加起来就是上面「世界书」那行；对不上的部分单列一行
    function worldBookEntries(s, esc, shown = 0) {
        const hit = s.breakdown.find(d => d.key === 'worldBook')?.entries;
        const miss = s.breakdown.find(d => d.key === 'worldBookMissing')?.entries;
        if (!hit && !miss) return '<div class="ovo-tk-note">这条回复是更新前记的，没存条目明细。下一条回复起，点这里能看到每个条目。</div>';
        const list = (hit || []).map(e => ({ name: e.name, value: Math.round(Number(e.tokens || 0)) }));
        let gap = shown - list.reduce((n, e) => n + e.value, 0);
        if (list.length && Math.abs(gap) <= list.length) { list[0].value += gap; gap = 0; }
        if (gap > 0) list.push({ name: '没归到具体条目的部分', value: gap, rest: true });
        if (gap < 0) { const raw = list.reduce((n, e) => n + e.value, 0) || 1; list.forEach(e => { e.value = Math.round(e.value * shown / raw); }); if (list.length) list[0].value += shown - list.reduce((n, e) => n + e.value, 0); }
        const rows = list.map(e => `<div class="ovo-tk-entry${e.rest ? ' miss' : ''}"><span>${esc(e.name)}</span><b>${e.value.toLocaleString()}</b></div>`).join('');
        const lost = (miss || []).map(e => `<div class="ovo-tk-entry miss"><span>${esc(e.name)}</span><b>${Number(e.chars || 0).toLocaleString()} 字</b></div>`).join('');
        return `${rows || '<div class="ovo-tk-note">这次没有认出世界书条目</div>'}${lost ? `<div class="ovo-tk-note">开着但没原样认出来（字数算到了别的行）：</div>${lost}` : ''}<div class="ovo-tk-note">条目是逐条算的词符数，加起来就是上面那行</div>`;
    }

    function open(message) {
        const s = message.tokenStats;
        if (!s) return;
        document.querySelector('.ovo-tk-mask')?.remove();
        const cached = Math.min(s.cached || 0, s.input || 0);
        const write = s.cacheWrite || 0;
        const fresh = Math.max(0, (s.input || 0) - cached - write);
        const thinking = Math.min(s.thinking || 0, s.output || 0);
        const answer = Math.max(0, (s.output || 0) - thinking);
        const total = (s.input || 0) + (s.output || 0);
        const hitRate = s.input ? Math.round(cached / s.input * 100) : 0;
        const price = priceOf(s.model);
        let money1 = '';
        if (price && !s.estimated) {
            const cost = (fresh * price.input + cached * price.input * price.read + write * price.input * 1.25 + (s.output || 0) * price.output) / 1e6;
            const saved = cached * price.input * (1 - price.read) / 1e6;
            money1 = `<div class="ovo-tk-sep"></div>${line('费用', money(cost))}${cached ? `<div class="ovo-tk-note">缓存节省 ${money(saved)}</div>` : ''}`;
        }
        const speed = s.totalMs > 0 && s.output ? `${(s.output / (s.totalMs / 1000)).toFixed(1)} tok/s` : '—';
        const mask = document.createElement('div');
        mask.className = 'ovo-tk-mask';
        mask.innerHTML = `<div class="ovo-tk-card" role="dialog" aria-label="token 明细">
            <div class="ovo-tk-head"><span>合计</span><b>${total.toLocaleString()} <small>tokens</small></b></div>
            ${s.model ? `<div class="ovo-tk-model">${String(s.model).replace(/[<>&]/g, '')}</div>` : ''}
            ${s.estimated ? '<div class="ovo-tk-note">接口这次没回传用量，下面是估算</div>' : ''}
            ${contextSection(s)}
            <div class="ovo-tk-section">${line('输入', (s.input || 0).toLocaleString())}
            ${bar([{ cls: 'hit', value: cached }, { cls: 'write', value: write }, { cls: 'miss', value: fresh }])}
            ${line('缓存命中', cached.toLocaleString(), 'hit', `${hitRate}%`)}
            ${write ? line('缓存写入', write.toLocaleString(), 'write') : ''}
            ${line('未缓存', fresh.toLocaleString(), 'miss')}</div>
            <div class="ovo-tk-section">${line('输出', (s.output || 0).toLocaleString())}
            ${bar([{ cls: 'hit', value: thinking }, { cls: 'miss', value: answer }])}
            ${line('思考', thinking.toLocaleString(), 'hit', s.thinkingEstimated ? '按字数估' : '')}
            ${line('回答', answer.toLocaleString(), 'miss')}</div>
            ${composition(s)}
            ${rounds(s)}
            <div class="ovo-tk-sep"></div>
            ${line('首响应', seconds(s.firstByteMs))}${line('首输出', seconds(s.firstOutputMs))}${line('耗时', `${(s.totalMs / 1000).toFixed(1)}s`)}${line('速度', speed)}
            ${money1}
        </div>`;
        mask.addEventListener('click', event => {
            if (event.target === mask) { mask.remove(); return; }
            const tap = event.target.closest && event.target.closest('[data-tk-detail]');
            if (tap) { const box = tap.nextElementSibling; if (box && box.classList.contains('ovo-tk-entries')) { box.hidden = !box.hidden; tap.classList.toggle('open', !box.hidden); } return; }
            const row = event.target.closest && event.target.closest('.ovo-tk-media-row[data-msg-id]');
            if (!row) return;
            const id = row.dataset.msgId;
            mask.remove();
            const chat = (typeof currentChatType !== 'undefined' && currentChatType === 'group' ? db.groups : db.characters)?.find(c => c.id === currentChatId);
            const list = chat ? (typeof ovoDisplayHistory === 'function' ? ovoDisplayHistory(chat) : chat.history || []) : [];
            if (!list.some(m => m && m.id === id) || !window.OvoChatMinimap) { if (typeof showToast === 'function') showToast('这条在聊天窗里不显示，可能是隐藏消息或已经不在了'); return; }
            window.OvoChatMinimap.jumpTo({ id, idx: 0 });
        });
        document.body.appendChild(mask);
    }

    function scan(root) {
        if (!(root instanceof Element)) return;
        const wrappers = root.matches('.message-wrapper[data-id]') ? [root] : root.querySelectorAll('.message-wrapper[data-id]');
        wrappers.forEach(wrapper => {
            const message = currentMessage(wrapper.dataset.id);
            if (message?.tokenStats) attach(wrapper, message);
        });
    }

    function mount() {
        if (!document.querySelector('link[href="css/modules/token_badge.css"]')) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'css/modules/token_badge.css';
            document.head.appendChild(link);
        }
        const area = document.getElementById('message-area');
        if (!area) return;
        new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(scan))).observe(area, { childList: true, subtree: true });
        scan(area);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
    else mount();

    window.OvoTokenBadge = { stamp, open, priceOf };
})();
