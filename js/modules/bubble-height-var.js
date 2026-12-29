// 主题可选：给每个气泡写上它自己的高度（--ovo-bh，单位 px 的纯数字），主题可以拿它按气泡高度缩放形状。
// 主题在 #chat-room-screen 上写 --ovo-bubble-measure: on 才量（iMessage 小尾巴防变形补丁用）；没写就什么都不做。
(function () {
    'use strict';

    const wanted = () => {
        const screen = document.getElementById('chat-room-screen');
        return !!screen && getComputedStyle(screen).getPropertyValue('--ovo-bubble-measure').trim().replace(/['"]/g, '') === 'on';
    };
    let ro = null;
    let watched = new WeakSet();

    function attach(area) {
        if (!wanted()) {
            if (ro) { ro.disconnect(); ro = null; watched = new WeakSet(); }
            return;
        }
        if (!ro) {
            ro = new ResizeObserver(entries => {
                for (const entry of entries) {
                    const el = entry.target;
                    const h = Math.round(el.offsetHeight);
                    if (h > 0 && el._ovoBh !== h) { el._ovoBh = h; el.style.setProperty('--ovo-bh', String(h)); }
                }
            });
        }
        area.querySelectorAll('.message-bubble, .voice-bubble').forEach(el => {
            if (watched.has(el)) return;
            watched.add(el);
            ro.observe(el);
        });
    }

    function start() {
        const area = document.getElementById('message-area');
        if (!area) { setTimeout(start, 500); return; }
        let queued = false;
        const run = () => { queued = false; attach(area); };
        const queue = () => { if (queued) return; queued = true; (window.requestAnimationFrame || setTimeout)(run); };
        new MutationObserver(queue).observe(area, { childList: true });
        new MutationObserver(queue).observe(document.head, { childList: true, subtree: true, characterData: true });
        attach(area);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
