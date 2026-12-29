// 工具回合里，思维链的小苹果挤到最后一行「调用：工具名」的左边，不单独占一行。
// 只挪苹果按钮本身（点它照样弹出思维链），思维链模块的代码不动。
(function () {
    'use strict';

    function squeeze(area) {
        if (window.OvoKelivo && window.OvoKelivo.on()) return; // 仿 Kelivo 主题自己把思考画成卡片
        area.querySelectorAll('.ovo-think-saved:not(.ovo-think-moved)').forEach(wrap => {
            const prev = wrap.previousElementSibling;
            // 移出上下文的调用行是藏起来的，苹果留在自己那一行
            if (!prev || !prev.classList.contains('mcp-activity-wrapper') || prev.classList.contains('mcp-context-trimmed')) return;
            // 主题要求放头像上方、而且他这一组已经有回复了：交给 think-tag-avatar.js
            if (window.OvoThinkAvatar && window.OvoThinkAvatar.claims(wrap)) return;
            const tag = wrap.querySelector('.ovo-think-tag');
            const line = prev.querySelector('.mcp-call-line');
            if (!tag || !line || prev.querySelector('.ovo-think-tag')) return;
            tag.classList.add('mcp-call-apple');
            prev.insertBefore(tag, line);
            prev.classList.add('mcp-has-apple');
            wrap.classList.add('ovo-think-moved');
        });
    }

    window.OvoCallApple = { squeeze };

    function start() {
        const area = document.getElementById('message-area');
        if (!area) { setTimeout(start, 500); return; }
        let queued = false;
        const run = () => { queued = false; squeeze(area); };
        new MutationObserver(() => {
            if (queued) return;
            queued = true;
            (window.requestAnimationFrame || setTimeout)(run);
        }).observe(area, { childList: true });
        squeeze(area);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
