// 聊天设置里的「便携」页：把常用的几项拼在一页。
// 原来四页一个不动，这页每一项都直接改原来那一项（或同一份数据），所以两边永远同步：
// 人设、天气、表情包分组、MCP 权限跟原表单一起点「保存所有更改」才存；世界书和主动消息改了立刻存。
(function () {
    'use strict';

    const TAB_ID = 'setting-tab-quick';
    const $ = id => document.getElementById(id);
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const sw = (attrs, checked) => `<label class="kkt-switch"><input type="checkbox" ${attrs} ${checked ? 'checked' : ''}><span class="kkt-slider"></span></label>`;
    const BOOK_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 6.5C10.3 5.2 8 4.6 4 4.6v13.6c4 0 6.3.6 8 1.9 1.7-1.3 4-1.9 8-1.9V4.6c-4 0-6.3.6-8 1.9z"/><path d="M12 6.5v13.6"/></svg>';

    function currentChar() {
        if (typeof db === 'undefined' || typeof currentChatId === 'undefined') return null;
        return (db.characters || []).find(c => c.id === currentChatId) || null;
    }

    function fire(el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); }

    // ---------- 搭页面 ----------

    function mount() {
        if ($(TAB_ID)) return true;
        const tabs = document.querySelector('#chat-settings-screen .settings-tabs');
        const form = $('chat-settings-form');
        const basic = $('setting-tab-basic');
        if (!tabs || !form || !basic) return false;

        const tab = document.createElement('div');
        tab.className = 'settings-tab-item';
        tab.dataset.tab = TAB_ID;
        tab.textContent = '便携';
        tabs.insertBefore(tab, tabs.firstChild);

        const page = document.createElement('div');
        page.id = TAB_ID;
        page.className = 'settings-tab-content';
        page.innerHTML = `
            <p class="ovo-qs-note">世界书和主动消息改了立刻生效；其余几项跟别的页一样，点最下面「保存所有更改」。</p>

            <div class="kkt-group ovo-qs-group" data-qs="proactive">
                <div class="ovo-qs-title">主动发消息</div>
                <div class="kkt-item"><div class="kkt-item-label">总开关</div><div class="kkt-item-control">${sw('data-p="enabled"')}</div></div>
                <div class="kkt-item"><div class="kkt-item-label">OVO 关着时<p class="kkt-item-hint">多久没动静来找你（分钟）</p></div><div class="kkt-item-control ovo-qs-pair"><input type="number" min="5" max="2880" data-p="closedMinutes">${sw('data-p="closedEnabled"')}</div></div>
                <div class="kkt-item"><div class="kkt-item-label">OVO 开着时<p class="kkt-item-hint">多久没动静来找你（分钟）</p></div><div class="kkt-item-control ovo-qs-pair"><input type="number" min="5" max="2880" data-p="openMinutes">${sw('data-p="openEnabled"')}</div></div>
                <p class="ovo-qs-status" data-qs-proactive-status></p>
            </div>

            <div class="kkt-group ovo-qs-group">
                <div class="ovo-qs-title">他的人设</div>
                <div class="kkt-item" style="display:block"><textarea class="ovo-qs-persona" data-qs-persona placeholder="详细描述角色的性格..."></textarea></div>
            </div>

            <div class="kkt-group ovo-qs-group">
                <div class="ovo-qs-title">世界书<span class="ovo-qs-sub">点书本看里面的条目</span></div>
                <div data-qs-books></div>
            </div>

            <div class="kkt-group ovo-qs-group">
                <div class="kkt-item"><div class="kkt-item-label">我这边的天气<p class="kkt-item-hint">城市在「拓展」页的天气那里设</p></div><div class="kkt-item-control">${sw('data-qs-weather')}</div></div>
            </div>

            <div class="kkt-group ovo-qs-group">
                <div class="ovo-qs-title">表情包库</div>
                <div class="kkt-item" style="display:block"><div class="ovo-qs-stickers" data-qs-stickers></div></div>
            </div>

            <div class="kkt-group ovo-qs-group">
                <div class="ovo-qs-title">MCP 工具</div>
                <div class="kkt-item" style="display:block"><div data-qs-mcp style="width:100%"></div></div>
            </div>`;
        form.insertBefore(page, form.firstChild);

        // 第一个按钮就是默认打开的这页
        tabs.querySelectorAll('.settings-tab-item').forEach(t => t.classList.toggle('active', t === tab));
        form.querySelectorAll(':scope > .settings-tab-content').forEach(c => c.classList.toggle('active', c === page));

        tabs.addEventListener('click', event => {
            const item = event.target.closest('.settings-tab-item');
            if (!item) return;
            if (item === tab) {
                tabs.querySelectorAll('.settings-tab-item').forEach(t => t.classList.toggle('active', t === tab));
                document.querySelectorAll('#chat-settings-screen .settings-tab-content').forEach(c => c.classList.toggle('active', c === page));
                const avatarPanel = $('setting-avatar-system-panel');
                if (avatarPanel) avatarPanel.style.display = 'none';
                const ext = $('setting-tab-ext');
                if (ext) ext.style.display = '';
                refresh();
            } else {
                tab.classList.remove('active');
                page.classList.remove('active');
            }
        });

        bind(page);
        return true;
    }

    // ---------- 各项跟原来那项接上 ----------

    function bind(page) {
        // 主动消息：直接改离线主动消息那份设置
        const pStatus = page.querySelector('[data-qs-proactive-status]');
        page.querySelector('[data-qs="proactive"]').addEventListener('change', event => {
            const input = event.target.closest('[data-p]');
            if (!input || !window.OvoProactive?.patch) return;
            const k = input.dataset.p;
            const value = input.type === 'checkbox' ? input.checked : input.value;
            pStatus.textContent = '同步中…';
            window.OvoProactive.patch({ [k]: value })
                .then(synced => { pStatus.textContent = synced ? '已存好，也同步到服务器了' : '已存好；魔法屋里还没填服务地址和 Token，所以没同步'; fillProactive(); })
                .catch(error => { pStatus.textContent = `已存在本机，同步失败：${error.message}`; });
        });
        page.querySelector('[data-qs="proactive"]').addEventListener('keydown', event => {
            if (event.key === 'Enter' && event.target.matches('input[type="number"]')) { event.preventDefault(); event.target.blur(); }
        });

        // 人设：跟设定页那个框同一个值
        const persona = page.querySelector('[data-qs-persona]');
        persona.addEventListener('input', () => {
            const orig = $('setting-char-persona');
            if (orig) { orig.value = persona.value; fire(orig, 'input'); }
            grow(persona);
        });

        // 天气：拨的就是原来那个开关
        const weather = page.querySelector('[data-qs-weather]');
        weather.addEventListener('change', () => {
            const orig = $('setting-user-weather-enabled');
            if (!orig) return;
            orig.checked = weather.checked;
            fire(orig, 'change');
        });

        // 表情包分组：点哪个就点原来那个
        page.querySelector('[data-qs-stickers]').addEventListener('click', event => {
            const tag = event.target.closest('.sticker-group-tag');
            if (!tag) return;
            const orig = Array.from(document.querySelectorAll('#setting-char-sticker-groups-container .sticker-group-tag')).find(t => t.dataset.group === tag.dataset.group);
            if (orig) orig.click();
            tag.classList.toggle('selected', !!orig?.classList.contains('selected'));
        });

        // MCP：这边改完，把原来那份重画成一样的
        const mcp = page.querySelector('[data-qs-mcp]');
        const pushMcp = () => {
            const orig = $('chat-mcp-settings');
            if (!orig || !window.McpManager) return;
            window.McpManager.renderPermissionEditor(orig, { mcpSettings: window.McpManager.readPermissionEditor(mcp) });
        };
        mcp.addEventListener('change', pushMcp);
        mcp.addEventListener('input', pushMcp);

        // 世界书：书本那一行
        const books = page.querySelector('[data-qs-books]');
        books.addEventListener('change', event => {
            const input = event.target.closest('[data-book-switch]');
            if (!input) return;
            setMounted(entriesOf(input.dataset.bookSwitch).filter(b => !b.isGlobal).map(b => b.id), input.checked);
        });
        books.addEventListener('click', event => {
            if (event.target.closest('.kkt-switch')) return;
            const row = event.target.closest('[data-book]');
            if (row) openBook(row.dataset.book);
        });
    }

    function grow(textarea) {
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(Math.max(textarea.scrollHeight, 160), 420) + 'px';
    }

    // ---------- 从原来那几项读回来 ----------

    function fillProactive() {
        const page = $(TAB_ID);
        const s = window.OvoProactive?.settings ? window.OvoProactive.settings() : null;
        if (!page || !s) return;
        page.querySelectorAll('[data-p]').forEach(input => {
            const v = s[input.dataset.p];
            if (input.type === 'checkbox') input.checked = input.dataset.p === 'enabled' ? !!v : v !== false;
            else if (document.activeElement !== input) input.value = v ?? '';
        });
    }

    function refresh() {
        const page = $(TAB_ID);
        if (!page) return;
        fillProactive();

        const persona = page.querySelector('[data-qs-persona]');
        const origPersona = $('setting-char-persona');
        if (origPersona && document.activeElement !== persona) { persona.value = origPersona.value; grow(persona); }

        const weather = page.querySelector('[data-qs-weather]');
        const origWeather = $('setting-user-weather-enabled');
        if (origWeather) weather.checked = origWeather.checked;

        const stickers = page.querySelector('[data-qs-stickers]');
        const origStickers = $('setting-char-sticker-groups-container');
        if (origStickers) {
            const tags = Array.from(origStickers.querySelectorAll('.sticker-group-tag'));
            stickers.innerHTML = tags.length
                ? tags.map(t => `<div class="sticker-group-tag${t.classList.contains('selected') ? ' selected' : ''}" data-group="${esc(t.dataset.group)}">${esc(t.dataset.group)}</div>`).join('')
                : `<span class="ovo-qs-empty">${esc(origStickers.textContent.trim() || '暂无表情包分组')}</span>`;
        }

        const mcp = page.querySelector('[data-qs-mcp]');
        const origMcp = $('chat-mcp-settings');
        if (window.McpManager && origMcp) {
            window.McpManager.renderPermissionEditor(mcp, { mcpSettings: window.McpManager.readPermissionEditor(origMcp) });
        } else {
            mcp.innerHTML = '<span class="ovo-qs-empty">MCP 还没准备好</span>';
        }

        renderBooks();
    }

    // ---------- 世界书 ----------

    function rootOf(book) {
        if (typeof worldBookRootName === 'function') return worldBookRootName(book);
        const path = String(book?.category || '').split(/[\/\\]/).map(p => p.trim()).filter(Boolean);
        return path[0] || '未分类';
    }

    function allEntries() {
        const list = (typeof db !== 'undefined' && Array.isArray(db.worldBooks)) ? db.worldBooks.slice() : [];
        if (typeof worldBookCompareByRank === 'function') { try { list.sort(worldBookCompareByRank()); } catch (_) {} }
        return list;
    }

    function entriesOf(root) { return allEntries().filter(b => rootOf(b) === root); }

    function mountedSet() { return new Set(currentChar()?.worldBookIds || []); }

    function bookRoots() {
        const roots = [];
        allEntries().forEach(b => { const r = rootOf(b); if (!roots.includes(r)) roots.push(r); });
        return roots;
    }

    function renderBooks() {
        const box = document.querySelector(`#${TAB_ID} [data-qs-books]`);
        if (!box) return;
        const roots = bookRoots();
        if (!roots.length) { box.innerHTML = '<div class="kkt-item"><span class="ovo-qs-empty">还没有世界书</span></div>'; return; }
        const mounted = mountedSet();
        box.innerHTML = roots.map(root => {
            const entries = entriesOf(root);
            const on = entries.filter(b => b.isGlobal || mounted.has(b.id)).length;
            const anyOwn = entries.some(b => !b.isGlobal && mounted.has(b.id));
            const onlyGlobal = entries.every(b => b.isGlobal);
            return `<div class="kkt-item ovo-qs-book" data-book="${esc(root)}">
                <span class="ovo-qs-book-icon">${BOOK_SVG}</span>
                <span class="ovo-qs-book-name">${esc(root)}</span>
                <span class="ovo-qs-book-count">${on}/${entries.length}</span>
                ${onlyGlobal ? '<span class="ovo-qs-tag">全局</span>' : sw(`data-book-switch="${esc(root)}" aria-label="挂载 ${esc(root)}"`, anyOwn)}
            </div>`;
        }).join('');
    }

    async function setMounted(ids, on) {
        const chat = currentChar();
        if (!chat || !ids.length) return;
        const before = chat.worldBookIds ? chat.worldBookIds.slice() : [];
        const next = new Set(before);
        ids.forEach(id => { if (on) next.add(id); else next.delete(id); });
        chat.worldBookIds = [...next];
        let saved;
        try { saved = typeof saveCharacter === 'function' ? await saveCharacter(chat.id) : await saveData(); } catch (_) { saved = false; }
        if (saved === false) {
            chat.worldBookIds = before;
            if (typeof showToast === 'function') showToast('世界书没存上，再试一次');
        }
        renderBooks();
        renderSheet();
    }

    let openRoot = null;

    function openBook(root) {
        openRoot = root;
        let sheet = $('ovo-qs-book-sheet');
        if (!sheet) {
            sheet = document.createElement('div');
            sheet.id = 'ovo-qs-book-sheet';
            sheet.className = 'ovo-qs-sheet';
            sheet.innerHTML = `<div class="ovo-qs-sheet-panel" role="dialog" aria-modal="true">
                <div class="ovo-qs-sheet-head"><button type="button" class="ovo-qs-sheet-back" aria-label="返回">‹</button><span class="ovo-qs-sheet-title"></span><span class="ovo-qs-sheet-count"></span></div>
                <div class="ovo-qs-sheet-body"></div></div>`;
            document.body.appendChild(sheet);
            sheet.addEventListener('click', event => {
                if (event.target === sheet || event.target.closest('.ovo-qs-sheet-back')) closeBook();
            });
            sheet.addEventListener('change', event => {
                const input = event.target.closest('[data-entry-switch]');
                if (input) setMounted([input.dataset.entrySwitch], input.checked);
            });
            sheet.addEventListener('click', event => {
                const name = event.target.closest('.ovo-qs-entry-main');
                if (name) name.closest('.ovo-qs-entry').classList.toggle('open');
            });
        }
        renderSheet();
        requestAnimationFrame(() => sheet.classList.add('visible'));
    }

    function closeBook() {
        openRoot = null;
        $('ovo-qs-book-sheet')?.classList.remove('visible');
    }

    function renderSheet() {
        const sheet = $('ovo-qs-book-sheet');
        if (!sheet || openRoot === null) return;
        const entries = entriesOf(openRoot);
        const mounted = mountedSet();
        const pos = { before: '前', middle: '中', after: '后' };
        sheet.querySelector('.ovo-qs-sheet-title').textContent = openRoot;
        sheet.querySelector('.ovo-qs-sheet-count').textContent = `${entries.filter(b => b.isGlobal || mounted.has(b.id)).length}/${entries.length}`;
        sheet.querySelector('.ovo-qs-sheet-body').innerHTML = entries.length ? entries.map(b => {
            const preview = String(b.content || '').trim();
            return `<div class="ovo-qs-entry${b.disabled ? ' is-off' : ''}">
                <div class="ovo-qs-entry-row">
                    <div class="ovo-qs-entry-main">
                        <span class="ovo-qs-entry-name">${esc(b.name || '未命名')}</span>
                        <span class="ovo-qs-tag">${pos[b.position] || '前'}</span>
                        ${b.isGlobal ? '<span class="ovo-qs-tag">全局</span>' : ''}
                        ${b.disabled ? '<span class="ovo-qs-tag is-off">已停用</span>' : ''}
                    </div>
                    ${b.isGlobal ? '' : sw(`data-entry-switch="${esc(b.id)}" aria-label="挂载 ${esc(b.name || '')}"`, mounted.has(b.id))}
                </div>
                ${preview ? `<div class="ovo-qs-entry-preview">${esc(preview.slice(0, 1200))}${preview.length > 1200 ? '…' : ''}</div>` : ''}
            </div>`;
        }).join('') : '<p class="ovo-qs-empty">这本书是空的</p>';
    }

    // ---------- 什么时候刷新 ----------

    function hookLoad() {
        if (typeof window.loadSettingsToSidebar !== 'function' || window.loadSettingsToSidebar.__ovoQuick) return;
        const original = window.loadSettingsToSidebar;
        const wrapped = function () {
            const result = original.apply(this, arguments);
            setTimeout(refresh, 0);
            return result;
        };
        wrapped.__ovoQuick = true;
        window.loadSettingsToSidebar = wrapped;
    }

    function start() {
        if (!mount()) return false;
        hookLoad();
        const screen = $('chat-settings-screen');
        if (screen) {
            new MutationObserver(() => {
                if (screen.classList.contains('active')) setTimeout(refresh, 50);
                else closeBook();
            }).observe(screen, { attributes: true, attributeFilter: ['class'] });
        }
        return true;
    }

    if (!document.querySelector('link[href="css/modules/quick_settings.css"]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'css/modules/quick_settings.css';
        document.head.appendChild(link);
    }

    if (!start()) {
        const observer = new MutationObserver(() => { if (start()) observer.disconnect(); });
        observer.observe(document.documentElement, { childList: true, subtree: true });
        window.addEventListener('load', () => { hookLoad(); }, { once: true });
    }
    window.addEventListener('load', hookLoad, { once: true });
})();
