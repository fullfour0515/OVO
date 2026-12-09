function renderWorldBookList(expandedCategory = null) {
    const worldBookListContainer = document.getElementById('world-book-list-container');
    worldBookListContainer.innerHTML = '';
    
    // 清理之前的 sortable 实例
    if (categorySortable) {
        try { categorySortable.destroy(); } catch (e) {}
        categorySortable = null;
    }
    itemSortables.forEach(s => {
        try { s.destroy(); } catch (e) {}
    });
    itemSortables = [];
    
    let filteredBooks = db.worldBooks;
    
    // 应用搜索和筛选
    const searchInput = document.getElementById('world-book-search-input');
    const filterSelect = document.getElementById('world-book-filter-select');
    
    if (filterSelect && filterSelect.value !== 'all') {
        const filterValue = filterSelect.value;
        if (filterValue === 'global') {
            filteredBooks = filteredBooks.filter(b => b.isGlobal);
        } else if (filterValue === 'disabled') {
            filteredBooks = filteredBooks.filter(b => b.disabled);
        }
    }
    
    let searchKeyword = '';
    if (searchInput && searchInput.value.trim()) {
        searchKeyword = searchInput.value.trim().toLowerCase();
        filteredBooks = filteredBooks.filter(b => {
            return worldBookMatchesSearch(b, searchKeyword);
        });
    }

    // 空书（新建了还没写条目的）只在不搜索不筛选时列出来
    const plainView = !searchKeyword && (!filterSelect || filterSelect.value === 'all');
    const emptyShelves = plainView ? wbShelfNames().filter(n => !(db.worldBooks || []).some(b => worldBookRootName(b) === n)) : [];
    document.getElementById('no-world-books-placeholder').style.display = (filteredBooks.length === 0 && !emptyShelves.length) ? 'block' : 'none';
    if (filteredBooks.length === 0 && !emptyShelves.length) {
        return;
    }

    // 解析多级分类 (支持 / 分隔)
    const categoryTree = Object.create(null);
    
    filteredBooks.forEach(book => {
        const categoryPath = worldBookCategoryPath(book.category);
        
        const parts = categoryPath.split(/[\/\\]/).map(p => p.trim()).filter(p => p);
        if (parts.length === 0) parts.push('未分类');

        let currentLevel = categoryTree;
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (!currentLevel[part]) {
                currentLevel[part] = { _books: [], _children: Object.create(null) };
            }
            if (i === parts.length - 1) {
                currentLevel[part]._books.push(book);
            }
            currentLevel = currentLevel[part]._children;
        }
    });

    emptyShelves.forEach(n => { if (!categoryTree[n]) categoryTree[n] = { _books: [], _children: Object.create(null) }; });

    // 递归渲染分类树
    function renderCategoryNode(nodeName, nodeData, level = 0, parentPath = '') {
        const fullPath = parentPath ? `${parentPath}/${nodeName}` : nodeName;
        
        const section = document.createElement('div');
        section.className = 'kkt-group collapsible-section';
        section.style.cssText = `background-color: #fff; border: none; margin-bottom: ${level === 0 ? '15px' : '0'}; box-shadow: none; margin-left: ${level > 0 ? '15px' : '0'}; border-left: ${level > 0 ? '2px solid #f0f0f0' : 'none'}; padding-left: ${level > 0 ? '10px' : '0'};`;
        section.dataset.category = fullPath; 

        // 搜索时，如果该分类包含匹配项，或者该分类本身名称匹配了关键词，则自动展开
        const header = document.createElement('div');
        header.className = 'kkt-item world-book-folder-header';
        header.style.cssText = `background-color: #fff; border-bottom: 1px solid #f5f5f5; cursor: pointer; padding: 15px; border-radius: 12px; margin-bottom: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.03);`;
        
        let checkboxHTML = '';
        if (isWorldBookMultiSelectMode) {
            // 如果该分类或其子分类下的所有书都被选中
            let allBookIds = [];
            function collectIds(nd) {
                allBookIds.push(...nd._books.map(b => b.id));
                Object.values(nd._children).forEach(collectIds);
            }
            collectIds(nodeData);
            
            if (allBookIds.length > 0) {
                const allSelected = allBookIds.every(id => selectedWorldBookIds.has(id));
                checkboxHTML = `<input type="checkbox" class="category-checkbox" data-category="${worldBookEscape(fullPath)}" ${allSelected ? 'checked' : ''} style="margin-right: 12px;">`;
            }
        }
        
        const categoryNameEscaped = worldBookEscape(nodeName);
        
        // 统计该分类及其所有子分类下的总条目数
        let totalCount = 0;
        function countBooks(nd) {
            totalCount += nd._books.length;
            Object.values(nd._children).forEach(countBooks);
        }
        countBooks(nodeData);

        const editCategoryBtnHTML = !isWorldBookMultiSelectMode
            ? `<button type="button" class="action-btn world-book-edit-category-btn" title="编辑当前层级名" style="padding: 4px; border: none; background: transparent; margin-right: 4px;"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>`
            : '';
        const deleteCategoryBtnHTML = !isWorldBookMultiSelectMode
            ? `<button type="button" class="action-btn world-book-delete-category-btn" title="删除该分类（其下条目将移至「未分类」）" style="padding: 6px; border: none; background: transparent; margin-left: 8px;"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: #ff3b30;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></button>`
            : '';
            
        header.innerHTML = `
            <div style="display: flex; align-items: center; width: 100%;">
                ${checkboxHTML}
                <div class="folder-icon" style="margin-right: 12px; color: var(--primary-color);">
                    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                    </svg>
                </div>
                <div class="category-toggle-area" style="flex-grow: 1; display: flex; justify-content: space-between; align-items: center;">
                    <div style="font-weight:600; color:#333; font-size: 16px; display: flex; align-items: center;">
                        ${categoryNameEscaped} <span style="color:#999; font-size:13px; font-weight:normal; margin-left:6px;">(${totalCount} 项)</span>
                    </div>
                    <div style="display: flex; align-items: center;">
                        ${editCategoryBtnHTML}
                        ${deleteCategoryBtnHTML}
                    </div>
                </div>
            </div>
        `;

        // 点击进入详情页
        header.addEventListener('click', (ev) => {
            if (ev.target.type === 'checkbox' || ev.target.closest('.action-btn')) return;
            currentWorldBookCategory = fullPath;
            document.getElementById('world-book-detail-title').textContent = nodeName;
            renderWorldBookDetailList(fullPath);
            switchScreen('world-book-detail-screen');
        });

        if (editCategoryBtnHTML) {
            const editCategoryBtn = header.querySelector('.world-book-edit-category-btn');
            if (editCategoryBtn) {
                editCategoryBtn.addEventListener('click', async (ev) => {
                    ev.stopPropagation();
                    const newName = prompt('输入新分类名（仅修改当前层级）：', nodeName);
                    if (newName === null) return;
                    const trimmed = newName.trim().replace(/[\/\\]/g, ''); // 不允许输入斜杠
                    if (!trimmed) return showToast('分类名不能为空且不能包含斜杠');
                    if (trimmed === nodeName) return;
                    
                    const parentPrefix = parentPath ? `${parentPath}/` : '';
                    const oldFullPath = `${parentPrefix}${nodeName}`;
                    const newFullPath = `${parentPrefix}${trimmed}`;
                    
                    db.worldBooks.forEach(book => {
                        let cat = worldBookCategoryPath(book.category);
                        if (cat === oldFullPath || cat.startsWith(`${oldFullPath}/`)) {
                            book.category = cat.replace(oldFullPath, newFullPath);
                        }
                    });
                    (db.moments?.contacts || []).forEach(contact => {
                        const paths = contact.worldBookBinding?.categoryPaths;
                        if (Array.isArray(paths)) contact.worldBookBinding.categoryPaths = paths.map(path => path === oldFullPath || path.startsWith(`${oldFullPath}/`) ? newFullPath + path.slice(oldFullPath.length) : path);
                    });
                    if (!parentPath && Array.isArray(db.worldBookCategoryOrder)) {
                        db.worldBookCategoryOrder = db.worldBookCategoryOrder.map(k => k === nodeName ? trimmed : k);
                    }
                    if (!parentPath && Array.isArray(db.worldBookShelves)) {
                        db.worldBookShelves = db.worldBookShelves.map(k => k === nodeName ? trimmed : k);
                    }
                    await saveData();
                    renderWorldBookList();
                    showToast('分类名已修改');
                });
            }
        }
        if (deleteCategoryBtnHTML) {
            const deleteCategoryBtn = header.querySelector('.world-book-delete-category-btn');
            if (deleteCategoryBtn) {
                deleteCategoryBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    let count = 0;
                    db.worldBooks.forEach(b => {
                        let cat = worldBookCategoryPath(b.category);
                        if (cat === fullPath || cat.startsWith(`${fullPath}/`)) count++;
                    });
                    if (count === 0) {
                        // 空书：确认一下直接删
                        if (!confirm(`删掉空的「${nodeName}」？`)) return;
                        wbRemoveShelf(fullPath);
                        saveData().then(() => renderWorldBookList());
                        return;
                    }
                    
                    pendingWbCategoryDelete = { category: fullPath, count };
                    document.getElementById('wb-delete-category-modal-title').textContent = `删除分类「${nodeName}」`;
                    document.getElementById('wb-delete-category-modal-desc').textContent = `该分类（及其子分类）下共有 ${count} 个条目。要同时删除这些条目，还是将它们移至「未分类」？`;
                    document.getElementById('world-book-delete-category-modal').classList.add('visible');
                });
            }
        }

        // 首页不再渲染具体书籍和子分类内容，只显示卡片
        section.appendChild(header);
        return section;
    }

    // 从根节点开始渲染 (读取保存的分类顺序)
    const rootKeys = typeof worldBookSortRootNames === 'function'
        ? worldBookSortRootNames(Object.keys(categoryTree))
        : Object.keys(categoryTree);

    rootKeys.forEach(rootKey => {
        const section = renderCategoryNode(rootKey, categoryTree[rootKey]);
        worldBookListContainer.appendChild(section);
    });

    // 长按整本书拖动排序：书的先后决定整本条目在提示词里的先后
    if (typeof ovoLongPressSort === 'function') {
        ovoLongPressSort(worldBookListContainer, {
            itemSelector: '.collapsible-section',
            keyOf: el => (el.dataset.category || '').split(/[\/\\]/)[0],
            enabled: () => !isWorldBookMultiSelectMode && !(document.getElementById('world-book-search-input')?.value || '').trim() && (document.getElementById('world-book-filter-select')?.value || 'all') === 'all',
            onDrop: async (keys) => {
                const all = [...new Set([...(db.worldBooks || []).map(b => worldBookRootName(b)), ...wbShelfNames()])];
                const rest = (db.worldBookCategoryOrder || []).filter(k => !keys.includes(k));
                db.worldBookCategoryOrder = [...keys, ...rest.filter(k => all.includes(k))];
                await saveData();
            }
        });
    }
}

function renderWorldBookDetailList(categoryPath) {
    const listContainer = document.getElementById('world-book-detail-list-container');
    if (!listContainer) return;
    listContainer.innerHTML = '';
    listContainer.classList.add('wb-rows');

    itemSortables.forEach(s => {
        try { s.destroy(); } catch (e) {}
    });
    itemSortables = [];

    if (typeof worldBookEnsureOrder === 'function' && worldBookEnsureOrder()) saveData();

    let filteredBooks = db.worldBooks.filter(b => worldBookInCategory(b, categoryPath));

    // 应用搜索和筛选
    const searchInput = document.getElementById('world-book-detail-search-input');
    const filterSelect = document.getElementById('world-book-detail-filter-select');
    
    if (filterSelect && filterSelect.value !== 'all') {
        const filterValue = filterSelect.value;
        if (filterValue === 'global') {
            filteredBooks = filteredBooks.filter(b => b.isGlobal);
        } else if (filterValue === 'disabled') {
            filteredBooks = filteredBooks.filter(b => b.disabled);
        }
    }
    
    if (searchInput && searchInput.value.trim()) {
        const searchKeyword = searchInput.value.trim().toLowerCase();
        filteredBooks = filteredBooks.filter(b => {
            return worldBookMatchesSearch(b, searchKeyword);
        });
    }

    const placeholder = document.getElementById('no-world-books-detail-placeholder');
    if (placeholder) placeholder.style.display = filteredBooks.length === 0 ? 'block' : 'none';

    if (filteredBooks.length === 0) return;

    const positionLabel = { before: '前', middle: '中', after: '后' };

    filteredBooks.forEach(book => {
        const li = document.createElement('li');
        li.className = 'list-item world-book-item wb-row';
        li.dataset.id = book.id;

        const isDisabled = !!book.disabled;
        if (isDisabled) li.classList.add('world-book-item-disabled');

        if (isWorldBookMultiSelectMode) {
            li.classList.add('is-selecting');
            if (selectedWorldBookIds.has(book.id)) li.classList.add('selected');
        }

        let sub = '';
        if (worldBookCategoryPath(book.category) !== worldBookCategoryPath(categoryPath)) {
            sub = worldBookCategoryPath(book.category).replace(categoryPath + '/', '');
        }
        const pos = positionLabel[book.position] || '前';
        const trigger = book.alwaysOn !== false
            ? '<span class="wb-row-mode">常驻</span>'
            : `<span class="wb-row-mode is-keyword" title="${worldBookEscape((book.keywords || []).join(', '))}">关键词</span>`;

        li.innerHTML = `<div class="wb-row-inner">
            <span class="wb-row-handle" aria-hidden="true">${isWorldBookMultiSelectMode ? '<span class="wb-row-check"></span>' : '<svg viewBox="0 0 10 16" width="10" height="16"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>'}</span>
            <span class="wb-row-name">${sub ? `<span class="wb-row-sub">${worldBookEscape(sub)} / </span>` : ''}${worldBookEscape(book.name)}</span>
            ${book.isGlobal ? '<span class="wb-row-tag is-global">全局</span>' : ''}
            <span class="wb-row-tag">${pos}</span>
            ${trigger}
        </div>`;

        if (!isWorldBookMultiSelectMode) {
            const sw = document.createElement('label');
            sw.className = 'wb-row-switch';
            sw.title = isDisabled ? '已关，不会被读取' : '已开';
            sw.innerHTML = `<input type="checkbox" ${isDisabled ? '' : 'checked'}><span></span>`;
            sw.addEventListener('click', ev => ev.stopPropagation());
            sw.querySelector('input').addEventListener('change', async (ev) => {
                const b = db.worldBooks.find(wb => wb.id === book.id);
                if (!b) return;
                b.disabled = !ev.target.checked;
                li.classList.toggle('world-book-item-disabled', b.disabled);
                sw.title = b.disabled ? '已关，不会被读取' : '已开';
                await saveData();
            });
            li.querySelector('.wb-row-inner').appendChild(sw);
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'wb-row-del ovo-sort-ignore';
            del.textContent = '删除';
            del.addEventListener('click', ev => {
                ev.stopPropagation();
                wbConfirmDeleteEntry(book.id, () => renderWorldBookDetailList(categoryPath));
            });
            li.appendChild(del);
        }
        listContainer.appendChild(li);
    });
    if (!isWorldBookMultiSelectMode) wbSetupRowSwipe(listContainer);
}

// 往左滑出删除按钮
const WB_DEL_WIDTH = 76;
function wbCloseOpenRows(container, except) {
    container.querySelectorAll('.wb-row.is-open').forEach(row => {
        if (row === except) return;
        row.classList.remove('is-open');
        const inner = row.querySelector('.wb-row-inner');
        if (inner) inner.style.transform = '';
    });
}
function wbSetupRowSwipe(container) {
    if (!container || container.__wbSwipe) return;
    container.__wbSwipe = true;
    let st = null;
    container.addEventListener('touchstart', e => {
        if (isWorldBookMultiSelectMode || e.touches.length !== 1) { st = null; return; }
        const row = e.target.closest('.wb-row');
        if (!row || e.target.closest('.wb-row-del')) { st = null; return; }
        const t = e.touches[0];
        st = { row, inner: row.querySelector('.wb-row-inner'), x0: t.clientX, y0: t.clientY, base: row.classList.contains('is-open') ? -WB_DEL_WIDTH : 0, dx: 0, mode: null };
        if (!row.classList.contains('is-open')) wbCloseOpenRows(container, row);
    }, { passive: true });
    container.addEventListener('touchmove', e => {
        if (!st || !st.inner) return;
        if (container.classList.contains('ovo-sort-active')) { st = null; return; }
        const t = e.touches[0];
        const dx = t.clientX - st.x0, dy = t.clientY - st.y0;
        if (!st.mode) {
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
            st.mode = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
            if (st.mode === 'h') st.inner.style.transition = 'none';
        }
        if (st.mode !== 'h') return;
        if (e.cancelable) e.preventDefault();
        st.dx = dx;
        const x = Math.max(-WB_DEL_WIDTH - 20, Math.min(0, st.base + dx));
        st.inner.style.transform = `translateX(${x}px)`;
    }, { passive: false });
    const finish = () => {
        if (!st) return;
        const { row, inner, mode, base, dx } = st;
        st = null;
        if (mode !== 'h' || !inner) return;
        inner.style.transition = '';
        const open = base + dx < -WB_DEL_WIDTH / 2;
        row.classList.toggle('is-open', open);
        inner.style.transform = open ? `translateX(${-WB_DEL_WIDTH}px)` : '';
        row.__wbSwiped = Date.now();
    };
    container.addEventListener('touchend', finish);
    container.addEventListener('touchcancel', finish);
    // 有一条开着的时候，点别处先收回去，不进编辑
    container.addEventListener('click', e => {
        if (e.target.closest('.wb-row-del')) return;
        const row = e.target.closest('.wb-row');
        if (row && row.__wbSwiped && Date.now() - row.__wbSwiped < 400) { e.stopPropagation(); e.preventDefault(); return; }
        if (container.querySelector('.wb-row.is-open')) {
            e.stopPropagation(); e.preventDefault();
            wbCloseOpenRows(container);
        }
    }, true);
}

// 浮出来的删除确认
function wbConfirmDeleteEntry(bookId, after) {
    const book = db.worldBooks.find(wb => wb.id === bookId);
    if (!book) return;
    document.querySelector('.wb-del-confirm')?.remove();
    const wrap = document.createElement('div');
    wrap.className = 'wb-del-confirm';
    wrap.innerHTML = `
        <div class="wb-del-confirm-card" role="dialog" aria-modal="true">
            <div class="wb-del-confirm-title">删掉「${worldBookEscape(book.name)}」？</div>
            <div class="wb-del-confirm-desc">删了就没了，绑了它的角色也会一起解绑。</div>
            <div class="wb-del-confirm-btns">
                <button type="button" class="wb-del-cancel">取消</button>
                <button type="button" class="wb-del-ok">删除</button>
            </div>
        </div>`;
    const close = () => {
        wrap.classList.remove('show');
        setTimeout(() => wrap.remove(), 180);
    };
    wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
    wrap.querySelector('.wb-del-cancel').addEventListener('click', close);
    wrap.querySelector('.wb-del-ok').addEventListener('click', async () => {
        close();
        await dexieDB.worldBooks.delete(bookId);
        db.worldBooks = db.worldBooks.filter(wb => wb.id !== bookId);
        (db.characters || []).forEach(char => {
            if (char.worldBookIds) char.worldBookIds = char.worldBookIds.filter(id => id !== bookId);
            if (char.offlineWorldBookIds) char.offlineWorldBookIds = char.offlineWorldBookIds.filter(id => id !== bookId);
        });
        (db.groups || []).forEach(group => {
            if (group.worldBookIds) group.worldBookIds = group.worldBookIds.filter(id => id !== bookId);
            if (group.offlineWorldBookIds) group.offlineWorldBookIds = group.offlineWorldBookIds.filter(id => id !== bookId);
        });
        await saveData();
        renderWorldBookList();
        if (after) after();
        showToast('已删除');
    });
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
}

function renderCategorizedWorldBookList(container, books, selectedIds, idPrefix) {
    container.innerHTML = '';
    if (!books || books.length === 0) {
        container.innerHTML = '<li style="color: #888; text-align: center; padding: 15px;">暂无世界书条目</li>';
        return;
    }

    // 选择世界书界面也支持多级分类渲染（这里为了简化展示，将多级路径拍平展示）
    const groupedBooks = books.reduce((acc, book) => {
        const category = worldBookCategoryPath(book.category);
        if (!acc[category]) {
            acc[category] = [];
        }
        acc[category].push(book);
        return acc;
    }, Object.create(null));

    let sortedCategories;
    if (typeof worldBookCompareByRank === 'function') {
        const byRank = worldBookCompareByRank();
        Object.values(groupedBooks).forEach(list => list.sort(byRank));
        sortedCategories = Object.keys(groupedBooks).sort((a, b) => byRank(groupedBooks[a][0], groupedBooks[b][0]));
    } else {
        sortedCategories = Object.keys(groupedBooks).sort((a, b) => {
            if (a === '未分类') return 1;
            if (b === '未分类') return -1;
            return a.localeCompare(b);
        });
    }

    sortedCategories.forEach(category => {
        const categoryBooks = groupedBooks[category];
        const allInCategorySelected = categoryBooks.every(book => selectedIds.includes(book.id));

        const groupEl = document.createElement('div');
        groupEl.className = 'world-book-category-group';

        groupEl.innerHTML = `
            <div class="world-book-category-header">
                <input type="checkbox" class="category-checkbox" ${allInCategorySelected ? 'checked' : ''}>
                <span class="category-name">${worldBookEscape(category)}</span>
                <span class="category-arrow">▼</span>
            </div>
            <ul class="world-book-items-list">
                ${categoryBooks.map(book => {
                    const isChecked = selectedIds.includes(book.id);
                    return `
                        <li class="world-book-select-item">
                            <input type="checkbox" class="item-checkbox" id="${idPrefix}-${book.id}" value="${book.id}" ${isChecked ? 'checked' : ''}>
                            <label for="${idPrefix}-${book.id}">${worldBookEscape(book.name)}</label>
                        </li>
                    `;
                }).join('')}
            </ul>
        `;
        container.appendChild(groupEl);
    });

    container.querySelectorAll('.world-book-category-header').forEach(header => {
        header.addEventListener('click', (e) => {
            if (e.target.type === 'checkbox') return; 
            const group = header.closest('.world-book-category-group');
            group.classList.toggle('open');
        });
    });

    container.querySelectorAll('.category-checkbox').forEach(checkbox => {
        checkbox.addEventListener('change', (e) => {
            const group = e.target.closest('.world-book-category-group');
            const itemCheckboxes = group.querySelectorAll('.item-checkbox');
            itemCheckboxes.forEach(itemCb => {
                itemCb.checked = e.target.checked;
            });
        });
    });

    container.querySelectorAll('.item-checkbox').forEach(checkbox => {
        checkbox.addEventListener('change', (e) => {
            const group = e.target.closest('.world-book-category-group');
            const categoryCheckbox = group.querySelector('.category-checkbox');
            const allItems = group.querySelectorAll('.item-checkbox');
            const allChecked = Array.from(allItems).every(item => item.checked);
            categoryCheckbox.checked = allChecked;
        });
    });
}
