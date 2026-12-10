// Kelivo 聊天记录导入：只往当前这个私聊窗口里加消息，不碰别的设置。
// 认 Kelivo「导出消息」出来的 Markdown / 纯文本（多选消息后导出），也可以直接粘贴。
// 用法：私聊设置 → 聊天记录 导出/导入 下面那一行。
(function () {
    'use strict';

    const HEADER_MD = /^>\s*(.+?)\s+·\s+(.+?)\s*$/;
    const HEADER_TXT = /^(\d{4}年\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}(?::\d{2})?|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}\.\d{1,2}\.\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?)\s+·\s+(.+?)\s*$/;
    const THINK_LABELS = ['思考内容', '思考內容', 'Thinking content', 'Thinking'];
    // Kelivo 把「固定上下文起点 / 上下文已压缩 / 已清空」写在消息正文后面，后面可能还跟一段压缩摘要，整段不要
    const CONTEXT_OP = /^(?:###\s+|\[)(?:固定上下文起[点點]|上下文已[压壓][缩縮]|上下文已清空|Fixed context start|Context compressed|Context cleared)\s+·\s+/;

    function parseTime(text) {
        const s = String(text || '').trim();
        let m = s.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
        if (!m) m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
        if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
        m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
        if (m) return new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)).getTime();
        return 0;
    }

    function headerOf(line) {
        let m = line.match(HEADER_MD);
        if (m && parseTime(m[1])) return { time: parseTime(m[1]), role: m[2] };
        m = line.match(HEADER_TXT);
        if (m) return { time: parseTime(m[1]), role: m[2] };
        return null;
    }

    // 拆出正文和思考。Markdown 里思考是「**思考内容**」后面跟 ```text 块；纯文本是「[思考内容]」后面一段。
    function splitBody(lines) {
        const body = [];
        const thinking = [];
        const opAt = lines.findIndex(l => CONTEXT_OP.test(l.trim()));
        if (opAt >= 0) lines = lines.slice(0, opAt);
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            const label = THINK_LABELS.find(l => t === `**${l}**` || t === `[${l}]`);
            if (label) {
                let j = i + 1;
                while (j < lines.length && !lines[j].trim()) j++;
                if (j < lines.length && /^```/.test(lines[j].trim())) {
                    let k = j + 1;
                    const block = [];
                    while (k < lines.length && !/^```\s*$/.test(lines[k].trim())) block.push(lines[k++]);
                    thinking.push(block.join('\n').trim());
                    i = k;
                    continue;
                }
                // 纯文本：思考段落到下一个空行为止
                const block = [];
                while (j < lines.length && lines[j].trim()) block.push(lines[j++]);
                thinking.push(block.join('\n').trim());
                i = j;
                continue;
            }
            body.push(lines[i]);
        }
        let text = body.join('\n')
            .replace(/<details>[\s\S]*?<\/details>/g, '')
            .replace(/!\[[^\]]*\]\(data:[^)]*\)/g, '[图片]')
            .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
            .replace(/<(thinking|think)>[\s\S]*?<\/\1>/gi, m => { thinking.push(m.replace(/^<\w+>|<\/\w+>$/g, '').trim()); return ''; });
        text = text.replace(/\n{3,}/g, '\n\n').trim();
        return { text, thinking: thinking.filter(Boolean).join('\n\n') };
    }

    function parseKelivo(raw) {
        const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
        const items = [];
        let cur = null;
        const flush = () => {
            if (!cur) return;
            // 去掉每条末尾的 --- 分隔线
            while (cur.lines.length && !cur.lines[cur.lines.length - 1].trim()) cur.lines.pop();
            if (cur.lines.length && /^-{3,}\s*$/.test(cur.lines[cur.lines.length - 1].trim())) cur.lines.pop();
            const { text, thinking } = splitBody(cur.lines);
            if (text || thinking) items.push({ time: cur.time, role: cur.role, text, thinking });
            cur = null;
        };
        for (const line of lines) {
            const h = headerOf(line.trim());
            if (h) { flush(); cur = { ...h, lines: [] }; continue; }
            if (cur) cur.lines.push(line);
        }
        flush();
        return items;
    }

    function splitBubbles(text, mode) {
        if (mode === 'none') return [text];
        const parts = mode === 'para' ? text.split(/\n\s*\n/) : text.split('\n');
        const out = parts.map(p => p.trim()).filter(Boolean);
        return out.length ? out : [text];
    }

    function currentChat() {
        if (typeof currentChatType === 'undefined' || currentChatType !== 'private') return null;
        return (db.characters || []).find(c => c.id === currentChatId) || null;
    }

    function keyOf(item) {
        let h = 0;
        const s = `${item.time}|${item.role}|${item.text}`;
        for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
        return `kelivo_${item.time}_${(h >>> 0).toString(36)}`;
    }

    function buildMessages(chat, items, opts) {
        const myName = chat.myName || '我';
        const charName = chat.realName || chat.name;
        const existing = new Set((chat.history || []).map(m => m.importKey).filter(Boolean));
        const out = [];
        let skipped = 0;
        // 没有时间的条目，按顺序排在导入的最后一条有时间的之后
        let last = 0;
        const base = Date.now() - items.length * 1000;
        items.forEach((item, idx) => {
            const key = keyOf(item);
            if (existing.has(key)) { skipped++; return; }
            const isMe = item.role === opts.myRole;
            let ts = item.time || Math.max(last + 1000, base + idx * 1000);
            ts = Math.max(ts, last + 1);
            if (opts.thinking && !isMe && item.thinking) {
                out.push({
                    id: `msg_${ts}_${Math.random().toString(36).slice(2, 8)}`,
                    role: 'assistant',
                    content: `<thinking>${item.thinking}</thinking>`,
                    timestamp: ts,
                    isThinking: true,
                    isContextDisabled: true,
                    thinkingDisplay: 'detail',
                    importSource: 'kelivo'
                });
                ts += 1;
            }
            if (item.text) {
                const bubbles = isMe ? [item.text] : splitBubbles(item.text, opts.split);
                bubbles.forEach((b, i) => {
                    const content = `[${isMe ? myName : charName}的消息：${b}]`;
                    out.push({
                        id: `msg_${ts}_${Math.random().toString(36).slice(2, 8)}`,
                        role: isMe ? 'user' : 'assistant',
                        content,
                        parts: [{ type: 'text', text: content }],
                        timestamp: ts,
                        importSource: 'kelivo',
                        importKey: i === 0 ? key : `${key}_${i}`
                    });
                    ts += 1;
                });
            }
            last = ts;
        });
        return { messages: out, skipped };
    }

    function el(tag, attrs, text) {
        const node = document.createElement(tag);
        if (attrs) Object.assign(node, attrs);
        if (text != null) node.textContent = text;
        return node;
    }

    function openDialog() {
        const chat = currentChat();
        if (!chat) { showToast('请在私聊窗口的设置里使用'); return; }

        const overlay = el('div');
        // 比统一选择层（30020）低一点，不然点下拉框弹出的选择层会被这个弹窗挡住
        overlay.style.cssText = 'position:fixed;inset:0;z-index:30010;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;';
        const win = el('div');
        win.style.cssText = 'background:#fff;color:#333;border-radius:16px;padding:16px;width:min(92vw,380px);max-height:86vh;overflow:auto;box-sizing:border-box;font-size:14px;';
        overlay.appendChild(win);

        const title = el('h3', null, `导入 Kelivo 聊天记录到「${chat.remarkName || chat.name}」`);
        title.style.cssText = 'margin:0 0 8px;font-size:16px;text-align:center;';
        const hint = el('p', null, '在 Kelivo 多选消息后导出 Markdown 或纯文本，选文件或把内容粘贴进来。只加到这个窗口，别的设置不动。');
        hint.style.cssText = 'margin:0 0 10px;color:#888;font-size:12px;line-height:1.5;';

        const fileBtn = el('button', { type: 'button', className: 'btn btn-secondary' }, '选择导出文件');
        fileBtn.style.cssText = 'width:100%;margin-bottom:8px;';
        const fileInput = el('input', { type: 'file', accept: '.md,.txt,text/plain,text/markdown' });
        fileInput.style.display = 'none';
        const area = el('textarea', { placeholder: '或者粘贴导出的内容' });
        area.style.cssText = 'width:100%;min-height:120px;border:1px solid #eee;border-radius:8px;padding:8px;box-sizing:border-box;font-size:12px;';

        const options = el('div');
        options.style.cssText = 'margin-top:10px;display:none;';
        const summary = el('p');
        summary.style.cssText = 'margin:0 0 8px;font-size:13px;';

        const row = (label, control) => {
            const r = el('div');
            r.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0;';
            const l = el('span', null, label);
            r.append(l, control);
            return r;
        };
        const meSelect = el('select');
        const splitSelect = el('select');
        [['line', '按换行拆成多条'], ['para', '按空行拆成多条'], ['none', '一条回复一个气泡']].forEach(([v, t]) => splitSelect.appendChild(el('option', { value: v }, t)));
        const posSelect = el('select');
        [['end', '接在现有记录后面'], ['start', '放在现有记录前面']].forEach(([v, t]) => posSelect.appendChild(el('option', { value: v }, t)));
        const thinkBox = el('input', { type: 'checkbox' });
        [meSelect, splitSelect, posSelect].forEach(s => { s.style.cssText = 'max-width:60%;border:1px solid #eee;border-radius:8px;padding:4px 6px;font-size:13px;'; });
        options.append(summary,
            row('哪个是我', meSelect),
            row('他的回复', splitSelect),
            row('放在哪里', posSelect),
            row('也导入思考（不进上下文）', thinkBox));

        const actions = el('div');
        actions.style.cssText = 'display:flex;gap:8px;margin-top:12px;';
        const okBtn = el('button', { type: 'button', className: 'btn btn-primary', disabled: true }, '导入');
        const cancelBtn = el('button', { type: 'button', className: 'btn btn-neutral' }, '取消');
        okBtn.style.flex = '1'; cancelBtn.style.flex = '1';
        actions.append(okBtn, cancelBtn);

        win.append(title, hint, fileBtn, fileInput, area, options, actions);
        document.body.appendChild(overlay);

        // 大段内容不放进输入框：手机上几 MB 文字塞进 textarea 会直接卡死，只留在内存里，框里显示开头一小段
        let items = [];
        let rawText = '';
        const clearBtn = el('button', { type: 'button', className: 'btn btn-neutral' }, '清空重来');
        clearBtn.style.cssText = 'width:100%;margin-top:6px;display:none;';
        area.after(clearBtn);
        const setRaw = (text, how) => {
            rawText = String(text || '');
            const n = rawText.length;
            area.readOnly = true;
            area.value = `已${how} ${n > 10000 ? (n / 10000).toFixed(1) + ' 万' : n} 字，正在识别……\n\n` + rawText.slice(0, 300) + (n > 300 ? '\n……' : '');
            clearBtn.style.display = 'block';
            summary.textContent = '';
            options.style.display = 'none';
            okBtn.disabled = true;
            setTimeout(() => {
                refresh();
                area.value = area.value.replace('正在识别……', items.length ? `认出 ${items.length} 条` : '没认出格式');
            }, 50);
        };
        clearBtn.addEventListener('click', () => {
            rawText = '';
            area.readOnly = false;
            area.value = '';
            clearBtn.style.display = 'none';
            items = [];
            options.style.display = 'none';
            okBtn.disabled = true;
        });
        area.addEventListener('paste', e => {
            const t = e.clipboardData && e.clipboardData.getData('text/plain');
            if (!t) return;
            e.preventDefault();
            setRaw(t, '粘贴');
        });
        const refresh = () => {
            if (!area.readOnly) rawText = area.value;
            items = parseKelivo(rawText);
            if (!items.length) {
                options.style.display = 'none';
                okBtn.disabled = true;
                if (rawText.trim()) { summary.textContent = ''; showToast('没认出 Kelivo 导出格式'); }
                return;
            }
            const roles = [...new Set(items.map(i => i.role))];
            const prev = meSelect.value;
            meSelect.innerHTML = '';
            roles.forEach(r => meSelect.appendChild(el('option', { value: r }, r)));
            const guess = roles.find(r => r === prev)
                || roles.find(r => r === chat.myName)
                || roles.find(r => /^(用户|我|User|You)$/i.test(r))
                // 带思考的是模型那边，从来没带过思考的那个名字就是我
                || (roles.length === 2 ? roles.find(r => items.some(i => i.role !== r && i.thinking) && !items.some(i => i.role === r && i.thinking)) : null)
                || roles.find(r => r !== (chat.realName || chat.name) && r !== chat.remarkName)
                || roles[0];
            meSelect.value = guess;
            const withThinking = items.filter(i => i.thinking).length;
            const first = items.find(i => i.time), lastItem = [...items].reverse().find(i => i.time);
            const fmt = t => new Date(t).toLocaleString('zh-CN', { hour12: false });
            summary.textContent = `认出 ${items.length} 条${withThinking ? `，其中 ${withThinking} 条带思考` : ''}${first ? `，${fmt(first.time)} 到 ${fmt(lastItem.time)}` : ''}`;
            options.style.display = 'block';
            okBtn.disabled = false;
        };

        fileBtn.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', async () => {
            const f = fileInput.files && fileInput.files[0];
            if (!f) return;
            setRaw(await f.text(), '读取文件');
            fileInput.value = '';
        });
        let timer;
        area.addEventListener('input', () => { if (area.readOnly) return; clearTimeout(timer); timer = setTimeout(refresh, 300); });
        cancelBtn.addEventListener('click', () => overlay.remove());

        okBtn.addEventListener('click', async () => {
            const target = (db.characters || []).find(c => c.id === chat.id);
            if (!target || !items.length) return;
            const { messages, skipped } = buildMessages(target, items, {
                myRole: meSelect.value,
                split: splitSelect.value,
                thinking: thinkBox.checked
            });
            if (!messages.length) { showToast(skipped ? '这些消息之前已经导入过了' : '没有可导入的消息'); return; }
            if (!Array.isArray(target.history)) target.history = [];
            if (posSelect.value === 'start') target.history.unshift(...messages);
            else target.history.push(...messages);
            okBtn.disabled = true;
            try {
                if (typeof saveCharacter === 'function') await saveCharacter(target.id);
                else if (typeof saveCurrentChat === 'function') await saveCurrentChat();
            } catch (e) {
                console.error('Kelivo 导入保存失败', e);
                showToast('保存失败：' + (e && e.message || e));
                okBtn.disabled = false;
                return;
            }
            overlay.remove();
            if (typeof currentPage !== 'undefined') currentPage = 1;
            if (typeof renderMessages === 'function' && currentChatId === target.id) renderMessages(false, true);
            if (typeof renderChatList === 'function') renderChatList();
            showToast(`已导入 ${messages.length} 个气泡${skipped ? `，跳过 ${skipped} 条重复` : ''}`);
        });
    }

    function inject() {
        if (document.getElementById('kelivo-import-btn')) return true;
        // 放在原来「聊天记录 导出 / 导入」那一行下面，找不到再放记忆存档那组
        const anchor = document.getElementById('import-chat-history-btn') || document.getElementById('archive-new-game-btn');
        const group = anchor && anchor.closest('.kkt-group');
        if (!group) return false;
        const item = el('div', { className: 'kkt-item kkt-item-clickable', id: 'kelivo-import-btn' });
        item.style.cssText = 'cursor:pointer;border-top:1px solid #f5f5f5;';
        const label = el('div', { className: 'kkt-item-label' }, '导入 Kelivo 聊天记录');
        const ctrl = el('div', { className: 'kkt-item-control' });
        ctrl.appendChild(el('span', { className: 'kkt-arrow' }, '›'));
        item.append(label, ctrl);
        item.addEventListener('click', openDialog);
        group.appendChild(item);
        return true;
    }

    window.OvoKelivoImport = { parse: parseKelivo, build: buildMessages, open: openDialog };

    if (typeof document !== 'undefined') {
        const tryInject = () => {
            if (inject()) return;
            const obs = new MutationObserver(() => { if (inject()) obs.disconnect(); });
            obs.observe(document.body, { childList: true, subtree: true });
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tryInject);
        else tryInject();
    }
})();
