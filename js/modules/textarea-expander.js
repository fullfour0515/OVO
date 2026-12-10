// 聊天设置里的人设框：点一下弹出放大编辑浮窗，取消不动原文，确认写回原框（保存仍按页面原来的保存）
(function () {
    'use strict';

    const TARGETS = {
        'setting-char-persona': '角色人设',
        'setting-my-persona': '我的人设',
        'setting-forum-supplement-persona-text': '已补齐的人设'
    };

    const style = document.createElement('style');
    style.textContent = `
        .ovo-tx-hint { cursor: pointer; }
        .ovo-tx-overlay { position: fixed; left: 0; right: 0; top: 0; height: 100%; z-index: 20050; display: flex; align-items: flex-start; justify-content: center;
            background: rgba(0,0,0,.35); padding: max(14px, env(safe-area-inset-top)) 12px 12px; box-sizing: border-box; }
        .ovo-tx-panel { width: 100%; max-width: 640px; background: #fff; border-radius: 16px; box-shadow: 0 10px 40px rgba(0,0,0,.18);
            display: flex; flex-direction: column; overflow: hidden; color: #222; }
        .ovo-tx-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-bottom: 1px solid #f0f0f0; gap: 8px; }
        .ovo-tx-title { font-size: 15px; font-weight: 600; flex: 1; text-align: center; }
        .ovo-tx-btn { border: none; border-radius: 8px; padding: 6px 14px; font-size: 15px; background: #f2f2f2; color: #555; cursor: pointer; }
        .ovo-tx-btn.ovo-tx-ok { background: #222; color: #fff; }
        .ovo-tx-area { flex: 1; width: 100%; box-sizing: border-box; border: none; outline: none; resize: none; padding: 12px 14px;
            font-size: 16px; line-height: 1.6; color: inherit; background: transparent; font-family: inherit; }
        .ovo-tx-count { font-size: 12px; color: #aaa; text-align: right; padding: 4px 12px 8px; }
    `;
    document.head.appendChild(style);

    let open = null;

    function fitHeight() {
        if (!open) return;
        const vv = window.visualViewport;
        const height = vv ? vv.height : window.innerHeight;
        const top = vv ? vv.offsetTop : 0;
        open.overlay.style.top = `${top}px`;
        open.overlay.style.height = `${height}px`;
        open.panel.style.height = `${Math.max(220, height - 26)}px`;
    }

    function close() {
        if (!open) return;
        open.overlay.remove();
        if (window.visualViewport) {
            window.visualViewport.removeEventListener('resize', fitHeight);
            window.visualViewport.removeEventListener('scroll', fitHeight);
        }
        document.removeEventListener('keydown', onKey, true);
        open = null;
    }

    function onKey(event) {
        if (event.key === 'Escape') { event.preventDefault(); close(); }
    }

    function show(source) {
        if (open) return;
        const overlay = document.createElement('div');
        overlay.className = 'ovo-tx-overlay';
        overlay.innerHTML = `<div class="ovo-tx-panel">
            <div class="ovo-tx-head"><button type="button" class="ovo-tx-btn ovo-tx-cancel">取消</button>
            <div class="ovo-tx-title"></div><button type="button" class="ovo-tx-btn ovo-tx-ok">确认</button></div>
            <textarea class="ovo-tx-area"></textarea><div class="ovo-tx-count"></div></div>`;
        const panel = overlay.querySelector('.ovo-tx-panel');
        const area = overlay.querySelector('.ovo-tx-area');
        const count = overlay.querySelector('.ovo-tx-count');
        overlay.querySelector('.ovo-tx-title').textContent = TARGETS[source.id] || '编辑';
        area.placeholder = source.placeholder || '';
        area.value = source.value;
        const updateCount = () => { count.textContent = `${area.value.length} 字`; };
        updateCount();
        area.addEventListener('input', updateCount);
        overlay.querySelector('.ovo-tx-cancel').addEventListener('click', close);
        overlay.querySelector('.ovo-tx-ok').addEventListener('click', () => {
            if (source.value !== area.value) {
                source.value = area.value;
                source.dispatchEvent(new Event('input', { bubbles: true }));
                source.dispatchEvent(new Event('change', { bubbles: true }));
            }
            close();
        });
        // 点浮窗外的灰色区域不关，免得手滑丢了改动
        overlay.addEventListener('click', event => event.stopPropagation());
        document.body.appendChild(overlay);
        open = { overlay, panel, source };
        fitHeight();
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', fitHeight);
            window.visualViewport.addEventListener('scroll', fitHeight);
        }
        document.addEventListener('keydown', onKey, true);
        area.focus({ preventScroll: true });
        area.setSelectionRange(0, 0);
        area.scrollTop = 0;
    }

    function bind(textarea) {
        if (!textarea || textarea.dataset.ovoExpander) return;
        textarea.dataset.ovoExpander = '1';
        // 原框只用来看，不弹键盘；点一下（不是滑动）才打开浮窗
        textarea.readOnly = true;
        textarea.classList.add('ovo-tx-hint');
        textarea.addEventListener('click', () => { textarea.blur(); show(textarea); });
    }

    function bindAll() {
        Object.keys(TARGETS).forEach(id => bind(document.getElementById(id)));
    }

    bindAll();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindAll, { once: true });
    window.addEventListener('load', bindAll, { once: true });
    let queued = false;
    new MutationObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; bindAll(); }); }).observe(document.body, { childList: true, subtree: true });
})();
