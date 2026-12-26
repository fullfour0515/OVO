// 主题可选：思维链小苹果挪到他那一组最后一条旁边、头像的正上方，不单独占一行。
// 主题在 #chat-room-screen 上写 --ovo-think-tag-place: avatar 才生效（TG·雾蓝用）；没写的主题照旧。
// 只挪苹果按钮本身（点它照样弹出思维链），思维链模块的代码不动；切到没这个设置的主题会挪回去。
(function () {
    'use strict';

    const wanted = () => {
        const screen = document.getElementById('chat-room-screen');
        return !!screen && getComputedStyle(screen).getPropertyValue('--ovo-think-tag-place').trim().replace(/['"]/g, '') === 'avatar';
    };

    // 思维链那一行后面、他这一组的最后一条（碰到她的消息或下一个思维链就停）
    function lastOfGroup(wrap) {
        let last = null;
        for (let el = wrap.nextElementSibling; el; el = el.nextElementSibling) {
            if (!el.classList.contains('message-wrapper')) continue;
            if (el.classList.contains('ovo-think-wrap') || el.classList.contains('sent')) break;
            if (el.classList.contains('received') && el.querySelector(':scope > .message-bubble-row > .message-info')) last = el;
        }
        return last;
    }

    function place(area) {
        const on = wanted();
        if (on) {
            area.querySelectorAll('.ovo-think-saved:not(.ovo-think-moved)').forEach(wrap => {
                const tag = wrap.querySelector('.ovo-think-tag');
                const target = lastOfGroup(wrap);
                const info = target && target.querySelector(':scope > .message-bubble-row > .message-info');
                if (!tag || !info || info.querySelector('.ovo-think-tag')) return;
                tag.classList.add('ovo-think-on-avatar');
                tag._ovoHome = tag.parentNode;
                info.appendChild(tag);
                wrap.classList.add('ovo-think-moved', 'ovo-think-moved-avatar');
            });
        } else {
            area.querySelectorAll('.ovo-think-on-avatar').forEach(tag => {
                const home = tag._ovoHome;
                const wrap = home && home.closest('.ovo-think-wrap');
                if (!home || !wrap || !wrap.isConnected) { tag.remove(); return; }
                tag.classList.remove('ovo-think-on-avatar');
                home.insertBefore(tag, home.firstChild);
                wrap.classList.remove('ovo-think-moved', 'ovo-think-moved-avatar');
            });
        }
    }

    function start() {
        const area = document.getElementById('message-area');
        if (!area) { setTimeout(start, 500); return; }
        let queued = false;
        const run = () => { queued = false; place(area); };
        const queue = () => { if (queued) return; queued = true; (window.requestAnimationFrame || setTimeout)(run); };
        new MutationObserver(queue).observe(area, { childList: true });
        // 换主题（对话框美化的 <style> 变了）时也看一下
        new MutationObserver(queue).observe(document.head, { childList: true, subtree: true, characterData: true });
        place(area);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
