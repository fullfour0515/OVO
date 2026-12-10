// --- 生图拼接：每个角色自己的「每张都加」「他出镜才加」「名字对照」 ---
// 他发图时只写这张图本身；风格、他的脸、团团邦邦是谁，由这里在发给生图前拼上去。
(function () {
    'use strict';

    function kitOf(character) {
        const k = character && character.imagePromptKit;
        return {
            always: (k && typeof k.always === 'string') ? k.always.trim() : '',
            face: (k && typeof k.face === 'string') ? k.face.trim() : '',
            names: (k && typeof k.names === 'string') ? k.names.trim() : ''
        };
    }

    // 「团团/Tuantuan = a little girl about five」一行一个
    function parseNames(text) {
        return String(text || '').split(/\n+/).map(line => {
            const m = line.match(/^\s*(.+?)\s*[=＝:：]\s*(.+?)\s*$/);
            if (!m) return null;
            const aliases = m[1].split(/[\/／、,，|]/).map(s => s.trim()).filter(Boolean);
            return aliases.length ? { aliases, desc: m[2] } : null;
        }).filter(Boolean);
    }

    const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    function replaceNames(prompt, names) {
        let out = String(prompt || '');
        parseNames(names).forEach(({ aliases, desc }) => {
            aliases.slice().sort((a, b) => b.length - a.length).forEach(alias => {
                const latin = /^[\x00-\x7f]+$/.test(alias);
                const re = latin ? new RegExp(`\\b${escapeRe(alias)}(?:'s)?\\b`, 'gi') : new RegExp(escapeRe(alias), 'g');
                out = out.replace(re, desc);
            });
        });
        return out;
    }

    // 他没写出镜标记时，从描述里猜画面里有没有他：自拍、男人/男生、他自己这些就算有。
    const SELF_HINT = /自拍|男人|男生|男性|男孩|少年|他自己|我自己|我的脸|selfie|\b(?:man|men|boy|guy|male|himself|he|his|him)\b/i;
    function guessSubject(prompt) {
        return SELF_HINT.test(String(prompt || '')) ? 'self' : 'other';
    }

    // 拼最终发给生图的提示词。subject 是 ovo_subject 标记：self/both 表示他在画面里；
    // 传 null 表示他没写标记，按描述猜。
    function apply(character, prompt, subject) {
        const kit = kitOf(character);
        if (!kit.always && !kit.face && !kit.names) return prompt;
        if (subject == null) subject = guessSubject(prompt);
        const body = replaceNames(prompt, kit.names);
        const parts = [];
        if (kit.always) parts.push(kit.always);
        parts.push(body);
        if (kit.face && (subject === 'self' || subject === 'both')) parts.push(kit.face);
        return parts.filter(Boolean).join('\n\n');
    }

    // 给他的发图格式补一句：生图模型不认识名字。填了对照就把对照也告诉他。
    function instruction(character) {
        const kit = kitOf(character);
        const list = parseNames(kit.names);
        let text = '{{ }} 里的英文是直接交给生图模型的，它不认识任何名字和昵称：不要写名字，把出镜的人、动物写成看得见的样子（性别、大概年纪、物种、外貌）。';
        if (list.length) {
            text += '对照：' + list.map(item => `${item.aliases[0]} = ${item.desc}`).join('；') + '。';
        }
        return text;
    }

    function needsSubjectMarker(character) {
        return !!kitOf(character).face;
    }

    window.OvoImagePromptKit = { kitOf, parseNames, replaceNames, apply, guessSubject, instruction, needsSubjectMarker };

    // ---------- 角色设置页里的三个框 ----------
    const FIELDS = [
        { key: 'always', id: 'ipk-always', label: '每张都加', rows: 3, hint: '生活感、风格这些，每张图都拼在最前面。' },
        { key: 'face', id: 'ipk-face', label: '他出镜时才加', rows: 4, hint: '他的长相。只有他自己判断画面里有他，才拼在最后；拍东西、拍团团邦邦都不加。' },
        { key: 'names', id: 'ipk-names', label: '名字对照', rows: 3, hint: '一行一个，比如：团团/Tuantuan = a little girl about five years old。会告诉他，发图前也会自动把名字换掉。' }
    ];

    function inject() {
        if (document.getElementById('ipk-group')) return true;
        const anchor = document.getElementById('gpt-artist-prompt');
        const group = anchor && anchor.closest('.kkt-group');
        if (!group) return false;
        const box = document.createElement('div');
        box.className = 'kkt-group';
        box.id = 'ipk-group';
        box.style.marginTop = '15px';
        box.innerHTML = `
            <div style="margin-bottom: 10px; padding-left: 8px;">
                <div class="kkt-item-label" style="font-weight: bold; color: var(--primary-color);">生图拼接</div>
                <p style="font-size: 11px; color: #999; margin: 3px 0 0;">他只描述这张图，下面这些在发给生图前自动拼上。所有生图平台都生效。</p>
            </div>
            ${FIELDS.map(f => `
            <div class="kkt-item" style="flex-direction: column; align-items: stretch; padding-bottom: 15px;">
                <div class="kkt-item-label" style="margin-bottom: 8px;">${f.label}</div>
                <textarea id="${f.id}" rows="${f.rows}" style="width: 100%; padding: 8px; border: 1px solid #e0e0e0; border-radius: 8px; resize: vertical; font-size: 13px; box-sizing: border-box;"></textarea>
                <p style="font-size: 12px; color: #999; margin: 5px 0 0;">${f.hint}</p>
            </div>`).join('')}`;
        group.insertAdjacentElement('afterend', box);
        return true;
    }

    function load(character) {
        if (!inject()) return;
        const kit = kitOf(character);
        FIELDS.forEach(f => { const el = document.getElementById(f.id); if (el) el.value = kit[f.key]; });
    }

    function save(character) {
        if (!character || !document.getElementById('ipk-group')) return;
        const next = {};
        FIELDS.forEach(f => { const el = document.getElementById(f.id); next[f.key] = el ? el.value.trim() : ''; });
        character.imagePromptKit = next;
    }

    function hook() {
        if (typeof window.loadSettingsToSidebar !== 'function' || typeof window.saveSettingsFromSidebar !== 'function') return false;
        if (window.loadSettingsToSidebar.__ipk) return true;
        const origLoad = window.loadSettingsToSidebar;
        const origSave = window.saveSettingsFromSidebar;
        const findChar = () => (typeof currentChatId !== 'undefined' && db && Array.isArray(db.characters)) ? db.characters.find(c => c.id === currentChatId) : null;
        window.loadSettingsToSidebar = function () {
            const result = origLoad.apply(this, arguments);
            try { load(findChar()); } catch (e) { console.warn('[生图拼接] 读取失败', e); }
            return result;
        };
        window.loadSettingsToSidebar.__ipk = true;
        window.saveSettingsFromSidebar = async function () {
            try { save(findChar()); } catch (e) { console.warn('[生图拼接] 保存失败', e); }
            return origSave.apply(this, arguments);
        };
        return true;
    }

    let tries = 0;
    (function wait() {
        if (hook()) { inject(); return; }
        if (++tries < 60) setTimeout(wait, 250);
    })();
})();
