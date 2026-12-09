// --- 世界书顺序：不用权重，按位置排 ---
// 书（根分类）的先后看 db.worldBookCategoryOrder，书里条目的先后看每条的 order。
// 拼提示词时：先按书的顺序，再按条目顺序。上面的靠前，下面的靠后。

function worldBookRootName(book) {
    const path = typeof worldBookCategoryPath === 'function' ? worldBookCategoryPath(book && book.category) : String((book && book.category) || '');
    const first = path.split(/[\/\\]/).map(p => p.trim()).filter(Boolean)[0];
    return first || '未分类';
}

// 第一次用的时候，没有 order 的条目按原来的权重（同权重按原先先后）排一遍，之后新加的排在最后。
function worldBookEnsureOrder() {
    const books = (typeof db !== 'undefined' && Array.isArray(db.worldBooks)) ? db.worldBooks : [];
    if (!books.length) return false;
    let changed = false;
    const hasOrder = b => Number.isFinite(b && b.order);
    if (!books.some(hasOrder)) {
        books
            .map((b, i) => ({ b, i, w: Number.isFinite(Number(b.weight)) ? Number(b.weight) : 100 }))
            .sort((x, y) => (x.w - y.w) || (x.i - y.i))
            .forEach((x, idx) => { x.b.order = idx; });
        changed = true;
    } else {
        let max = Math.max(...books.filter(hasOrder).map(b => b.order));
        books.forEach(b => {
            if (!hasOrder(b)) { b.order = ++max; changed = true; }
        });
    }
    const before = books.map(b => b.id).join('|');
    books.sort((a, b) => a.order - b.order);
    if (books.map(b => b.id).join('|') !== before) changed = true;
    return changed;
}

function worldBookSortRootNames(names) {
    const order = (typeof db !== 'undefined' && Array.isArray(db.worldBookCategoryOrder)) ? db.worldBookCategoryOrder : null;
    return names.slice().sort((a, b) => {
        if (order) {
            const ia = order.indexOf(a), ib = order.indexOf(b);
            if (ia !== -1 || ib !== -1) {
                if (ia === -1) return 1;
                if (ib === -1) return -1;
                return ia - ib;
            }
        }
        if (a === '未分类') return 1;
        if (b === '未分类') return -1;
        return a.localeCompare(b);
    });
}

// id -> 名次（越小越靠前）
function worldBookRankMap() {
    worldBookEnsureOrder();
    const books = (typeof db !== 'undefined' && Array.isArray(db.worldBooks)) ? db.worldBooks : [];
    const roots = worldBookSortRootNames([...new Set(books.map(worldBookRootName))]);
    const rootIndex = new Map(roots.map((r, i) => [r, i]));
    const ranked = books.slice().sort((a, b) => (rootIndex.get(worldBookRootName(a)) - rootIndex.get(worldBookRootName(b))) || (a.order - b.order));
    return new Map(ranked.map((b, i) => [b.id, i]));
}

function worldBookCompareByRank(rankMap) {
    const map = rankMap || worldBookRankMap();
    const rank = b => {
        const id = b && typeof b === 'object' ? b.id : b;
        return map.has(id) ? map.get(id) : Number.MAX_SAFE_INTEGER;
    };
    return (a, b) => rank(a) - rank(b);
}

// 拖完以后：这几条按新顺序，占回它们原来的那几个 order 位置，别的条目不动。
function worldBookApplyEntryOrder(idsInNewOrder) {
    worldBookEnsureOrder();
    const byId = new Map(db.worldBooks.map(b => [b.id, b]));
    const moved = idsInNewOrder.map(id => byId.get(id)).filter(Boolean);
    const slots = moved.map(b => b.order).sort((a, b) => a - b);
    moved.forEach((b, i) => { b.order = slots[i]; });
    db.worldBooks.sort((a, b) => a.order - b.order);
}

// 长按拖动排序（手机上长按，电脑上按住鼠标不动一会儿）。
// 按住不动松手 = onHoldRelease（原来的长按多选）；按住拖动松手 = onDrop(新顺序的 key 数组)。
function ovoLongPressSort(container, opts) {
    if (!container || container.__ovoLongPressSort) return;
    container.__ovoLongPressSort = true;
    const itemSelector = opts.itemSelector;
    const keyOf = opts.keyOf || (el => el.dataset.id);
    const delay = opts.delay || 380;
    let state = null;
    let suppressClick = false;

    const scrollParent = el => {
        let node = el.parentElement;
        while (node && node !== document.body) {
            const s = getComputedStyle(node);
            if (/(auto|scroll)/.test(s.overflowY) && node.scrollHeight > node.clientHeight) return node;
            node = node.parentElement;
        }
        return document.scrollingElement || document.documentElement;
    };

    const items = () => Array.from(container.querySelectorAll(itemSelector)).filter(el => el.parentElement === state.parent);

    const reset = () => {
        if (!state) return;
        clearTimeout(state.timer);
        cancelAnimationFrame(state.raf);
        if (state.item) {
            state.item.classList.remove('ovo-sort-dragging');
            state.item.style.transform = '';
        }
        container.classList.remove('ovo-sort-active');
        state = null;
    };

    const layout = () => {
        if (!state || !state.active) return;
        const item = state.item;
        const pointerTop = state.y - state.grab;
        const center = pointerTop + state.h / 2;
        // 在兄弟之间挪位置
        let moved = true;
        while (moved) {
            moved = false;
            const prev = item.previousElementSibling;
            const next = item.nextElementSibling;
            if (prev && prev.matches(itemSelector)) {
                const r = prev.getBoundingClientRect();
                if (center < r.top + r.height / 2) { state.parent.insertBefore(item, prev); moved = true; continue; }
            }
            if (next && next.matches(itemSelector)) {
                const r = next.getBoundingClientRect();
                if (center > r.top + r.height / 2) { state.parent.insertBefore(next, item); moved = true; }
            }
        }
        item.style.transform = '';
        const natural = item.getBoundingClientRect().top;
        item.style.transform = `translateY(${pointerTop - natural}px)`;
    };

    const tick = () => {
        if (!state || !state.active) return;
        const sp = state.scroller;
        const box = sp === document.scrollingElement || sp === document.documentElement
            ? { top: 0, bottom: window.innerHeight }
            : sp.getBoundingClientRect();
        const edge = 56;
        let dy = 0;
        if (state.y < box.top + edge) dy = -Math.ceil((box.top + edge - state.y) / 6);
        else if (state.y > box.bottom - edge) dy = Math.ceil((state.y - (box.bottom - edge)) / 6);
        if (dy) { sp.scrollTop += dy; layout(); }
        state.raf = requestAnimationFrame(tick);
    };

    const begin = (e, x, y) => {
        if (opts.enabled && !opts.enabled()) return;
        if (e.target.closest('input, label, button, .ovo-sort-ignore, a, textarea, select')) return;
        const item = e.target.closest(itemSelector);
        if (!item || !container.contains(item)) return;
        reset();
        state = { item, parent: item.parentElement, x0: x, y0: y, x, y, active: false, startKeys: null };
        state.timer = setTimeout(() => {
            if (!state) return;
            const rect = item.getBoundingClientRect();
            state.active = true;
            state.grab = state.y - rect.top;
            state.h = rect.height;
            state.scroller = scrollParent(container);
            state.startKeys = items().map(keyOf).join('\u0001');
            item.classList.add('ovo-sort-dragging');
            container.classList.add('ovo-sort-active');
            try { if (navigator.vibrate) navigator.vibrate(12); } catch (err) {}
            state.raf = requestAnimationFrame(tick);
        }, delay);
    };

    const move = (e, x, y) => {
        if (!state) return;
        state.x = x; state.y = y;
        if (!state.active) {
            if (Math.abs(x - state.x0) > 8 || Math.abs(y - state.y0) > 8) reset(); // 是在滑动列表，不是长按
            return;
        }
        if (e.cancelable) e.preventDefault();
        layout();
    };

    const end = () => {
        if (!state) return;
        if (!state.active) { reset(); return; }
        const item = state.item;
        const keys = items().map(keyOf);
        const changed = keys.join('\u0001') !== state.startKeys;
        const travelled = Math.abs(state.y - state.y0) > 10;
        reset();
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 400);
        if (changed) opts.onDrop && opts.onDrop(keys, item);
        else if (!travelled) opts.onHoldRelease && opts.onHoldRelease(item);
    };

    container.addEventListener('touchstart', e => { const t = e.touches[0]; if (e.touches.length === 1) begin(e, t.clientX, t.clientY); else reset(); }, { passive: true });
    container.addEventListener('touchmove', e => { const t = e.touches[0]; move(e, t.clientX, t.clientY); }, { passive: false });
    container.addEventListener('touchend', end);
    container.addEventListener('touchcancel', reset);
    container.addEventListener('mousedown', e => { if (e.button === 0) begin(e, e.clientX, e.clientY); });
    window.addEventListener('mousemove', e => { if (state) move(e, e.clientX, e.clientY); });
    window.addEventListener('mouseup', () => { if (state) end(); });
    container.addEventListener('click', e => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);
    container.addEventListener('contextmenu', e => { if (state) { e.preventDefault(); e.stopPropagation(); } }, true);
}

// 编辑页里的「权重」那一栏不用了，藏起来（旧数据里的权重留着不删）。
(function hideWorldBookWeightField() {
    let tries = 0;
    const run = () => {
        const input = document.getElementById('world-book-weight');
        const group = input && input.closest('.form-group');
        if (group) { group.style.display = 'none'; return; }
        if (++tries < 40) setTimeout(run, 250);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();

// --- 书（根分类）：首页 ➕ 新建一本空书，点进去再写条目，条目不用再填分类 ---
function wbShelfNames() {
    return (typeof db !== 'undefined' && Array.isArray(db.worldBookShelves)) ? db.worldBookShelves.filter(n => typeof n === 'string' && n.trim()) : [];
}
function wbRemoveShelf(path) {
    const root = String(path || '').split(/[\/\\]/)[0];
    if (Array.isArray(db.worldBookShelves)) db.worldBookShelves = db.worldBookShelves.filter(n => n !== root);
    if (Array.isArray(db.worldBookCategoryOrder) && !(db.worldBooks || []).some(b => worldBookRootName(b) === root)) {
        db.worldBookCategoryOrder = db.worldBookCategoryOrder.filter(n => n !== root);
    }
}
async function wbCreateShelf() {
    const raw = prompt('新书叫什么？');
    if (raw === null) return;
    const name = raw.trim().replace(/[\/\\]/g, '');
    if (!name) return showToast('书名不能为空，也不能带斜杠');
    const exists = wbShelfNames().includes(name) || (db.worldBooks || []).some(b => worldBookRootName(b) === name);
    if (!exists) {
        db.worldBookShelves = [...wbShelfNames(), name];
        const order = Array.isArray(db.worldBookCategoryOrder) ? db.worldBookCategoryOrder.slice()
            : worldBookSortRootNames([...new Set((db.worldBooks || []).map(worldBookRootName))]);
        if (!order.includes(name)) order.push(name);
        db.worldBookCategoryOrder = order;
        await saveData();
        renderWorldBookList();
    }
    currentWorldBookCategory = name;
    document.getElementById('world-book-detail-title').textContent = name;
    renderWorldBookDetailList(name);
    switchScreen('world-book-detail-screen');
}

// 编辑条目页：从哪进来就回哪去
let wbEditReturnTarget = 'world-book-screen';
function wbSetEditReturn(target) {
    wbEditReturnTarget = target || 'world-book-screen';
    const back = document.querySelector('#edit-world-book-screen .back-btn');
    if (back) back.setAttribute('data-target', wbEditReturnTarget);
}

// 编辑条目页：条目分类整块藏掉（归属由所在的书决定），注入位置做小，正文框拉长
(function wbTidyEntryForm() {
    const run = () => {
        const cat = document.getElementById('world-book-category');
        const group = cat && cat.closest('.form-group');
        if (group) group.classList.add('wb-hidden-category');
        const form = document.getElementById('edit-world-book-form');
        if (form) form.classList.add('wb-entry-form');
        const radio = form && form.querySelector('.radio-group');
        if (radio) {
            radio.classList.add('wb-pos-seg');
            const outer = radio.parentElement;
            if (outer && outer.classList.contains('form-group')) outer.classList.add('wb-pos-row');
        }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
    setTimeout(run, 1500);
})();
