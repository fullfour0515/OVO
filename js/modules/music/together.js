// --- 一起听（在聊天里）---
// 在播放器里邀请他一起听以后，不再开小弹窗聊天：
// 一起听时，他每次回你，上下文带上歌手、歌名、最近 4 句歌词、播放列表附近 15 首和从你喜欢的歌里随机抽的 15 首；
// 没在一起听时，带你每个歌单各 10 首和从喜欢里随机抽的 10 首加搜歌提示。这段只临时挂在这一轮最后，不存进聊天记录，不会越堆越多。
// 搜歌没放成，聊天里记一句没放成和原因（不带歌单），他下一轮知道。
// 他写 [切歌：歌名] 从列出的歌里切，写 [搜歌：歌名] 去曲库搜着放；标记从显示里去掉，聊天里留一条灰色提示。
(function () {
    'use strict';
    const KEY = 'ovoMusicTogether';
    const QUEUE_LISTED = 15, LIKED_TOGETHER = 15, PER_PLAYLIST_IDLE = 10, LIKED_IDLE = 10;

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

    // display：聊天里显示的短句（不给就显示全文），全文进他的上下文
    function pushEvent(character, text, display = '') {
        if (!character || !Array.isArray(character.history)) return;
        const content = `[${text}]`;
        character.history.push({
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            role: 'system', content, parts: [{ type: 'text', text: content }],
            timestamp: Date.now(), isMusicEvent: true, ...(display ? { musicEventDisplay: display } : {})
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

    // 作词作曲编曲之类的署名行不算歌词
    const CREDIT = /^\s*(?:作词|作曲|编曲|作詞|作曲|編曲|词|詞|曲|制作人?|製作人?|监制|監製|和声|和聲|混音|录音|錄音|母带|母帶|吉他|贝斯|貝斯|鼓|键盘|鍵盤|弦乐|弦樂|出品|发行|發行|统筹|統籌|策划|企划|OP|SP|ISRC|Lyrics?(?:\s*by)?|Lyricist|Composer|Composed\s*by|Written\s*by|Arrange[rd]?(?:\s*by)?|Producer|Produced\s*by|Mix(?:ed|ing)?(?:\s*by)?|Master(?:ed|ing)?(?:\s*by)?)\s*[：:/]/i;
    function lyricWindow(t) {
        const p = P(); const st = p?.state; if (!st || !Array.isArray(st.lyric) || !st.lyric.length) return '';
        const now = (p.audio && Number.isFinite(p.audio.currentTime) ? p.audio.currentTime : (lib()?.position || 0)) + (st.lyricOffset || 0);
        const title = t ? norm(t.name) : '';
        const lines = st.lyric.filter(l => l.text && !CREDIT.test(l.text) && !(title && norm(l.text).startsWith(title) && /[-—–]/.test(l.text)));
        let idx = -1;
        for (let i = 0; i < lines.length; i++) { if (lines[i].time <= now) idx = i; else break; }
        if (idx < 0) return '';
        return lines.slice(Math.max(0, idx - 3), idx + 1).map(l => l.text).join('\n');
    }

    // 从一串歌里取前 limit 首（跳过已经列过的）
    function taker(seen) {
        return (keys, limit) => { let n = 0; return (keys || []).map(find).filter(Boolean).filter(tr => { if (n >= limit || seen.has(tr.key)) return false; seen.add(tr.key); n++; return true; }); };
    }
    // 喜欢的歌每次随机抽，不再总是最近点的那十几首（她不常点喜欢，老是那几首）。
    // 缓存模式下这段挂在这一轮最后、不进缓存前缀，每轮换一批不影响缓存；不开缓存时它在系统提示词里，本来每轮就重算。
    const shuffledLiked = d => {
        const list = [...(d.liked || [])];
        for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
        return list;
    };

    // 没在一起听：她的歌单 + 搜歌提示，一放成就开始一起听，之后就能看到歌词。
    function idlePrompt(character) {
        if (!character || !P()) return '';
        const me = userName(character);
        // 设置里关掉「没一起听时把歌单给他看」：只留搜歌那一句，不列歌名（排查英文思考时用）
        const digest = db.musicSettings?.idleDigest === false ? '' : libraryDigest(character);
        return `<listening_together>\n${digest ? digest + '\n' : ''}想放别的歌给${me}听，写 [搜歌：歌名] 或 [搜歌：歌名 — 歌手]，会去曲库搜，搜到就放。一放你们就开始一起听，之后你能看到正在放的歌和歌词。这些标记不会显示给${me}。\n</listening_together>`;
    }

    // 搜歌没放成时附给他：她每个歌单 10 首 + 最近喜欢的 10 首
    function libraryDigest(character) {
        const me = userName(character), d = lib();
        const out = [];
        if (d) {
            const take = taker(new Set());
            (d.playlists || []).forEach(pl => {
                const rows = take(pl.keys, PER_PLAYLIST_IDLE);
                if (rows.length) out.push(`${me}的歌单「${pl.name}」（${(pl.keys || []).length} 首）：${rows.map(label).join('；')}`);
                else if ((pl.keys || []).length) out.push(`${me}的歌单「${pl.name}」（${pl.keys.length} 首）`);
            });
            const liked = take(shuffledLiked(d), LIKED_IDLE);
            if (liked.length) out.push(`${me}喜欢的歌里随手抽的几首（一共 ${(d.liked || []).length} 首）：${liked.map(label).join('；')}`);
        }
        if (!out.length) return '';
        return `${out.join('\n')}\n想放这些歌，写 [切歌：歌名] 或 [切歌：歌名 — 歌手]，直接从${me}的曲库放。`;
    }

    function prompt(character) {
        if (!activeFor(character)) return idlePrompt(character);
        const s = read(), d = lib(), p = P();
        if (!d) return '';
        const me = userName(character);
        const t = p?.current?.() || find(d.current);
        const status = p?.state?.status;
        const playing = status === 'playing' || status === 'buffering' || status === 'loading';
        const out = [];
        out.push(`你和${me}正在一起听歌，已经一起听了 ${fmt((Date.now() - s.startedAt) / 1000)}。`);
        if (t) {
            out.push(`歌手：${t.artist || '未知'}\n歌名：${t.name || '未知'}${playing ? '' : '\n（暂停中）'}`);
            const ly = lyricWindow(t);
            out.push(ly ? `最近的歌词：\n${ly}` : (p?.state?.lyric?.length ? '还在前奏，没开唱。' : '这首歌暂时没拿到歌词。'));
        } else out.push('现在还没放歌。');

        const seen = new Set();
        const take = taker(seen);
        const queue = (d.queue || []);
        if (queue.length) {
            const ci = Math.max(0, queue.indexOf(d.current));
            const from = Math.max(0, Math.min(ci - 4, queue.length - QUEUE_LISTED)), slice = queue.slice(from, from + QUEUE_LISTED);
            const rows = slice.map(find).filter(Boolean).map(tr => { seen.add(tr.key); return `${tr.key === d.current ? '▶ ' : '  '}${label(tr)}`; });
            out.push(`播放列表（共 ${queue.length} 首${queue.length > slice.length ? '，这里列出当前附近的' : ''}）：\n${rows.join('\n')}`);
        }
        const liked = take(shuffledLiked(d), LIKED_TOGETHER);
        if (liked.length) out.push(`${me}喜欢的歌里随手抽的几首（一共 ${(d.liked || []).length} 首，上面列过的不重复）：${liked.map(label).join('；')}`);

        out.push(`切歌：在回复里写 [切歌：歌名] 或 [切歌：歌名 — 歌手]，只从上面列出的歌里挑。\n搜歌：想放列表里没有的歌，写 [搜歌：歌名] 或 [搜歌：歌名 — 歌手]，会去曲库搜，搜到就接在当前这首后面放。\n这两个标记都不会显示给${me}。`);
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
        const re = /\[(切歌|搜歌)[：:]\s*([^\]\n]+?)\s*\]/g;
        const found = [...text.matchAll(re)];
        if (!found.length) return text;
        const cleaned = text.replace(re, '').replace(/\n{3,}/g, '\n\n').trim();
        const [, kind, query] = found[found.length - 1];
        const p = P();
        if (!p) return cleaned;
        if (!activeFor(character)) {
            // 没在一起听：他放了歌，就算一起听开始了
            if (!character) return cleaned;
            if (kind === '切歌') {
                const t = pick(query);
                if (!t) { void searchAndPlay(query, character, true); return cleaned; }
                startSession(character);
                playTrack(t);
                pushEvent(character, `${charName(character)}放了：${label(t)}，开始一起听`);
                return cleaned;
            }
            void searchAndPlay(query, character, true);
            return cleaned;
        }
        if (kind === '搜歌') { void searchAndPlay(query, character); return cleaned; }
        const t = pick(query);
        if (!t) { window.showToast?.(`${charName(character)}想切「${query}」，列表和歌单里没有`); return cleaned; }
        playTrack(t);
        pushEvent(character, `${charName(character)}切到了：${label(t)}`);
        return cleaned;
    }

    function playTrack(t) {
        const p = P(), d = lib(); if (!p || !d) return;
        try {
            const queue = d.queue || (d.queue = []);
            let idx = queue.indexOf(t.key);
            if (idx < 0) {
                // 搜来的歌插在当前这首后面，放完接着原来的列表
                const ci = queue.indexOf(d.current);
                idx = ci >= 0 ? ci + 1 : queue.length;
                queue.splice(idx, 0, t.key);
            }
            void Promise.resolve(p.play(t.key, { index: idx })).catch(() => {});
        } catch (_) {}
    }

    function startSession(character) {
        if (read()) end(true);
        const session = { id: character.id, startedAt: Date.now(), startedBy: 'char' };
        localStorage.setItem(KEY, JSON.stringify(session));
        try { window.dispatchEvent(new CustomEvent('ovo-music-together', { detail: session })); } catch (_) {}
    }

    // 列表里没有就去曲库搜，挑歌名歌手最贴的那首
    async function searchAndPlay(query, character, startTogether = false) {
        const Prov = window.MusicProviders, Lib = L();
        if (!Prov || !Lib) { window.showToast?.(`${charName(character)}想放「${query}」，没找到`); return; }
        const parts = String(query).split(/\s*(?:—|–|--| - |\/)\s*/);
        const qName = norm(parts[0]), qArtist = norm(parts.slice(1).join(''));
        try {
            const keyword = parts.filter(Boolean).join(' ');
            // 所有能搜的曲库一起搜（跟搜索页的曲库下拉同一份），当前选的曲库排最前，同分时优先它
            const selected = Prov.get(db.musicSettings?.provider) || {};
            const others = db.musicSettings?.fallback === false ? [] : Prov.all().filter(p => !p.key && p.id !== 'jerry' && p.search !== false).flatMap(p => p.sources || []);
            const sources = [...new Set([db.musicSettings?.source, ...(selected.sources || []), ...others])].filter(src => src && src !== 'local');
            if (!sources.length) sources.push('netease');
            const settled = await Promise.allSettled(sources.map(src => Prov.run('search', keyword, src)));
            const tracks = Lib.remember(settled.flatMap(r => r.status === 'fulfilled' ? (r.value?.tracks || []) : []));
            if (!tracks.length) {
                // 说清楚是哪一步没成：接口全挂了，还是都说没有这首
                const failed = settled.filter(r => r.status === 'rejected').map(r => String(r.reason?.message || r.reason || '')).filter(Boolean);
                const notes = settled.flatMap(r => r.status === 'fulfilled' ? (r.value?.notes || []) : []);
                const why = failed.length === settled.length && failed.length ? `曲库都连不上：${failed[0].slice(0, 120)}` : `几个曲库都说没有这首${notes.length ? `（${notes.slice(0, 2).join('；').slice(0, 160)}）` : ''}`;
                throw Object.assign(new Error(why), { searchEmpty: true });
            }
            const score = tr => {
                const n = norm(tr.name), a = norm(tr.artist); let sc = 0;
                if (n === qName) sc = 100; else if (n && qName && (n.includes(qName) || qName.includes(n))) sc = 50;
                if (qArtist) { if (a === qArtist) sc += 40; else if (a && (a.includes(qArtist) || qArtist.includes(a))) sc += 20; }
                return sc;
            };
            const best = tracks.reduce((b, tr) => score(tr) > score(b) ? tr : b, tracks[0]);
            Promise.resolve(Lib.save?.()).catch(() => {});
            if (startTogether) {
                startSession(character);
                playTrack(best);
                pushEvent(character, `${charName(character)}搜歌放了：${label(best)}，开始一起听`);
                return;
            }
            if (!activeFor(character)) return;
            playTrack(best);
            pushEvent(character, `${charName(character)}搜到并切到了：${label(best)}`);
        } catch (e) {
            console.warn('[OvoMusicTogether] 搜歌失败', query, e);
            const why = e?.searchEmpty ? e.message : `出错了（${String(e?.message || e).slice(0, 80)}）`;
            window.showToast?.(`${charName(character)}想放「${query}」没放成：${why}`);
            // 记进聊天，他下一轮能看到没放成和原因
            const short = `${charName(character)}想放「${query}」，没放成：${why}`.replace(/[\[\]]/g, '');
            pushEvent(character, short);
        }
    }

    window.OvoMusicTogether = { get, activeFor, start, end, prompt, handleCommands, pick };
})();
