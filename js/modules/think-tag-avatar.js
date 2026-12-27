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

    function infoFor(wrap) {
        const target = lastOfGroup(wrap);
        const info = target && target.querySelector(':scope > .message-bubble-row > .message-info');
        return info && !info.querySelector('.ovo-think-tag') ? info : null;
    }

    function place(area) {
        const on = wanted();
        if (on) {
            // 工具回合：苹果先被 call-apple.js 挤到「调用：」那一行了，等他的回复出来就接着挪到头像上
            area.querySelectorAll('.mcp-has-apple > .mcp-call-apple').forEach(tag => {
                const mcp = tag.parentNode;
                const wrap = mcp.nextElementSibling;
                if (!wrap || !wrap.classList.contains('ovo-think-saved')) return;
                const info = infoFor(wrap);
                const home = wrap.querySelector('.ovo-think-row');
                if (!info || !home) return;
                tag.classList.remove('mcp-call-apple');
                mcp.classList.remove('mcp-has-apple');
                tag.classList.add('ovo-think-on-avatar');
                tag._ovoHome = home;
                info.appendChild(tag);
                wrap.classList.add('ovo-think-moved', 'ovo-think-moved-avatar');
            });
            // 已经挪上去的：他这一组后面又冒出新气泡（一条条流出来时），跟着挪到新的最后一条上
            area.querySelectorAll('.ovo-think-on-avatar').forEach(tag => {
                const wrap = tag._ovoHome && tag._ovoHome.closest('.ovo-think-wrap');
                if (!wrap || !wrap.isConnected) return;
                const info = infoFor(wrap);
                if (info && info !== tag.parentNode) info.appendChild(tag);
            });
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
            let restored = false;
            area.querySelectorAll('.ovo-think-on-avatar').forEach(tag => {
                const home = tag._ovoHome;
                const wrap = home && home.closest('.ovo-think-wrap');
                if (!home || !wrap || !wrap.isConnected) { tag.remove(); return; }
                tag.classList.remove('ovo-think-on-avatar');
                home.insertBefore(tag, home.firstChild);
                wrap.classList.remove('ovo-think-moved', 'ovo-think-moved-avatar');
                restored = true;
            });
            // 挪回来以后，工具回合的苹果照旧回到「调用：」那一行
            if (restored && window.OvoCallApple) window.OvoCallApple.squeeze(area);
        }
    }

    // 给 call-apple.js 问：这个思维链是不是马上要挪到头像上（是的话它就别先抢走）
    window.OvoThinkAvatar = { claims: wrap => wanted() && !!infoFor(wrap) };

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
