// --- 一起听（在聊天里）---
// 在播放器里邀请他一起听以后，不再开小弹窗聊天：
// 每次他在私聊里回你，上下文都带上正在放的歌、附近几句歌词、播放列表和你的歌单；
// 他想换歌就在回复里写 [切歌：歌名]，这里接住、切歌、从显示里去掉，并在聊天里留一条灰色提示。
(function () {
    'use strict';
    const KEY = 'ovoMusicTogether';
    const MAX_LISTED = 160;

    function read() {
        try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return v && v.id ? v : null; } catch (_) { return null; }
    }
    function get() { return read(); }
    function activeFor(character) { const s = read(); return !!(s && character && s.id === character.id); }

    const L = () => window.MusicLibrary, P = () => window.MusicPlayer;
    function lib() {
        try { if (!db.musicLibrary || !Array.isArray(db.musicLibrary.tracks)) L()?.init?.(); } catch (_) {}
        return db.musicLibrary && Array.isArray(db.musicLibrary.tracks) ? db.musicLibrary : null;
    }
    const find = key => lib()?.tracks.find(t => t.key === key);
    const label = t => t ? `${t.name || '未知歌曲'} — ${t.artist || '未知歌手'}` : '';
    const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const userName = c => (c && (c.myName || c.myNickname)) || '我';
    const charName = c => (c && (c.realName || c.name)) || '他';

    function pushEvent(character, text) {
        if (!character || !Array.isArray(character.history)) return;
        const content = `[${text}]`;
        character.history.push({
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            role: 'system', content, parts: [{ type: 'text', text: content }],
            timestamp: Date.now(), isMusicEvent: true
        });
        Promise.resolve(typeof saveCharacter === 'function' ? saveCharacter(character.id) : saveData()).then(() => {
            if (typeof renderMessages === 'function' && typeof currentChatId !== 'undefined' && currentChatId === character.id) renderMessages(false, true);
            if (typeof renderChatList === 'function') renderChatList();
        }).catch(() => {});
    }

    function start(charId) {
        const prev = read();
        const character = (db.characters || []).find(c => c.id === charId);
        if (!character) return null;
        if (prev && prev.id !== charId) end(true);
        if (prev && prev.id === charId) return prev;
        const session = { id: charId, startedAt: Date.now() };
        localStorage.setItem(KEY, JSON.stringify(session));
        const t = P()?.current?.();
        pushEvent(character, `${userName(character)}邀请${charName(character)}一起听歌${t ? '：' + label(t) : ''}`);
        return session;
    }
    function end(silent = false) {
        const s = read();
        localStorage.removeItem(KEY);
        if (!s || silent) return;
        const character = (db.characters || []).find(c => c.id === s.id);
        if (character) pushEvent(character, `一起听结束了，一起听了 ${fmt((Date.now() - s.startedAt) / 1000)}`);
    }

    function lyricWindow() {
        const p = P(); const st = p?.state; if (!st || !Array.isArray(st.lyric) || !st.lyric.length) return '';
        const now = (p.audio && Number.isFinite(p.audio.currentTime) ? p.audio.currentTime : (lib()?.position || 0)) + (st.lyricOffset || 0);
        const lines = st.lyric.filter(l => l.text);
        let idx = -1;
        for (let i = 0; i < lines.length; i++) { if (lines[i].time <= now) idx = i; else break; }
        if (idx < 0) return lines.slice(0, 3).map(l => `  ${l.text}`).join('\n') + '\n（还在前奏）';
        return lines.slice(Math.max(0, idx - 2), idx + 4).map((l, i, arr) => {
            const real = Math.max(0, idx - 2) + i;
            return `${real === idx ? '▶ ' : '  '}${l.text}`;
        }).join('\n');
    }

    function prompt(character) {
        if (!activeFor(character)) return '';
        const s = read(), d = lib(), p = P();
        if (!d) return '';
        const me = userName(character);
        const t = p?.current?.() || find(d.current);
        const status = p?.state?.status;
        const playing = status === 'playing' || status === 'buffering' || status === 'loading';
        const pos = p?.audio && Number.isFinite(p.audio.currentTime) && p.audio.src ? p.audio.currentTime : (d.position || 0);
        const dur = p?.audio && Number.isFinite(p.audio.duration) ? p.audio.duration : (t?.duration || 0);
        const out = [];
        out.push(`你和${me}正在一起听歌，已经一起听了 ${fmt((Date.now() - s.startedAt) / 1000)}。`);
        if (t) {
            out.push(`现在${playing ? '正在放' : '停在'}：${label(t)}${t.album ? '（' + t.album + '）' : ''}，${fmt(pos)}${dur ? ' / ' + fmt(dur) : ''}${playing ? '' : '（暂停中）'}`);
            const ly = lyricWindow();
            out.push(ly ? `这会儿唱到的歌词：\n${ly}` : '这首歌暂时没拿到歌词。');
        } else out.push('现在还没放歌。');

        let listed = 0;
        const seen = new Set();
        const take = keys => keys.map(find).filter(Boolean).filter(tr => { if (seen.has(tr.key) || listed >= MAX_LISTED) return false; seen.add(tr.key); listed++; return true; });
        const queue = (d.queue || []);
        if (queue.length) {
            const ci = Math.max(0, queue.indexOf(d.current));
            const from = Math.max(0, ci - 5), slice = queue.slice(from, from + 40);
            const rows = slice.map(find).filter(Boolean).map((tr, i) => { seen.add(tr.key); listed++; return `${tr.key === d.current ? '▶ ' : '  '}${label(tr)}`; });
            out.push(`播放列表（共 ${queue.length} 首${queue.length > slice.length ? '，这里列出当前附近的' : ''}）：\n${rows.join('\n')}`);
        }
        (d.playlists || []).forEach(pl => {
            const rows = take(pl.keys || []);
            if (rows.length) out.push(`${me}的歌单「${pl.name}」（${(pl.keys || []).length} 首）：${rows.map(label).join('；')}`);
            else if ((pl.keys || []).length) out.push(`${me}的歌单「${pl.name}」（${pl.keys.length} 首）`);
        });
        const liked = take(d.liked || []);
        if (liked.length) out.push(`${me}点了喜欢的歌：${liked.map(label).join('；')}`);

        out.push(`想换歌就在回复里写 [切歌：歌名] 或 [切歌：歌名 — 歌手]，只能挑上面出现过的歌，写了就会直接切过去放。这个标记不会显示给${me}。`);
        return `<listening_together>\n${out.join('\n\n')}\n</listening_together>`;
    }

    const norm = v => String(v || '').toLowerCase().replace(/[\s·・\-—–_'"“”‘’《》「」（）()]/g, '');
    function pick(query) {
        const d = lib(); if (!d) return null;
        const parts = String(query).split(/\s*(?:—|–|--| - |\/)\s*/);
        const qName = norm(parts[0]), qArtist = norm(parts.slice(1).join(''));
        const pool = [...new Set([...(d.queue || []), ...(d.playlists || []).flatMap(p => p.keys || []), ...(d.liked || []), ...(d.recent || []), ...d.tracks.map(t => t.key)])].map(find).filter(Boolean);
        const score = t => {
            const n = norm(t.name), a = norm(t.artist);
            let sc = 0;
            if (n === qName) sc = 100; else if (n && qName && (n.includes(qName) || qName.includes(n))) sc = 60; else if (norm(t.name + t.artist) === norm(query)) sc = 90; else return 0;
            if (qArtist) { if (a === qArtist) sc += 30; else if (a && (a.includes(qArtist) || qArtist.includes(a))) sc += 15; else sc -= 40; }
            return sc;
        };
        let best = null, bestScore = 0;
        pool.forEach(t => { const sc = score(t); if (sc > bestScore) { best = t; bestScore = sc; } });
        return bestScore >= 50 ? best : null;
    }

    // 从他的回复里接住 [切歌：…]，切歌后把标记从显示内容里去掉
    function handleCommands(text, character) {
        if (!text || typeof text !== 'string') return text;
        const re = /\[切歌[：:]\s*([^\]\n]+?)\s*\]/g;
        const found = [...text.matchAll(re)];
        if (!found.length) return text;
        const cleaned = text.replace(re, '').replace(/\n{3,}/g, '\n\n').trim();
        if (!activeFor(character)) return cleaned;
        const query = found[found.length - 1][1];
        const t = pick(query);
        const p = P();
        if (!t || !p) {
            window.showToast?.(`${charName(character)}想放「${query}」，歌单里没找到`);
            return cleaned;
        }
        try {
            const queue = lib().queue || [];
            const idx = queue.indexOf(t.key);
            p.play(t.key, idx >= 0 ? { index: idx } : {});
        } catch (_) {}
        pushEvent(character, `${charName(character)}切到了：${label(t)}`);
        return cleaned;
    }

    window.OvoMusicTogether = { get, activeFor, start, end, prompt, handleCommands, pick };
})();
