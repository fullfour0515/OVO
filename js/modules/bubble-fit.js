// 气泡收身：时间浮在右下角（TG 那几套）时，如果字一行装得下、时间却被挤到第二行，
// 浏览器会把气泡撑到最宽，右边空一大块。这里量出字真正占的宽度，把气泡收回去。
// 只动纯文字气泡（不碰图片、卡片、引用、翻译），只写 inline width，量不准就原样放着。
(function () {
    'use strict';
    if (window.OvoBubbleFit) return;

    const OK_TAGS = new Set(['BR', 'SPAN', 'A', 'B', 'I', 'EM', 'STRONG', 'U', 'S', 'DEL', 'CODE', 'MARK', 'SMALL', 'SUB', 'SUP']);

    function plainText(bubble) {
        const kids = bubble.children;
        let content = null, time = null;
        for (const k of kids) {
            if (k.classList.contains('bubble-content') && !content) content = k;
            else if (k.classList.contains('message-time') && !time) time = k;
            else return null;
        }
        if (!content || !time) return null;
        for (const el of content.querySelectorAll('*')) {
            if (!OK_TAGS.has(el.tagName)) return null;
        }
        if (!content.textContent.trim()) return null;
        return { content, time };
    }

    function lineRects(content) {
        const r = document.createRange();
        r.selectNodeContents(content);
        return Array.from(r.getClientRects()).filter(x => x.width > 0.5 && x.height > 0.5);
    }

    function fitOne(bubble, area) {
        const parts = plainText(bubble);
        if (!parts) { unfit(bubble); return; }
        if (bubble.offsetParent === null) return;
        const tcs = getComputedStyle(parts.time);
        if (tcs.float !== 'right' || tcs.display === 'none') { unfit(bubble); return; }
        const key = parts.content.textContent.length + '|' + parts.content.textContent.slice(-12) + '|' + area.clientWidth;
        if (bubble.dataset.ovoFitKey === key) return;

        // 先放开，量自然状态
        if (bubble.dataset.ovoFit) { bubble.style.width = ''; delete bubble.dataset.ovoFit; }
        else if (bubble.style.width) return; // 别人设的宽度不碰

        const rects = lineRects(parts.content);
        if (!rects.length) return;
        const tr = parts.time.getBoundingClientRect();
        const lastBottom = Math.max(...rects.map(x => x.bottom));
        // 时间和最后一行字在同一行：不用收
        if (tr.top < lastBottom - 2) { bubble.dataset.ovoFitKey = key; return; }

        const bs = getComputedStyle(bubble);
        const padL = parseFloat(bs.paddingLeft) || 0, padR = parseFloat(bs.paddingRight) || 0;
        const borL = parseFloat(bs.borderLeftWidth) || 0, borR = parseFloat(bs.borderRightWidth) || 0;
        const cr = parts.content.getBoundingClientRect();
        const left = Math.min(cr.left, ...rects.map(x => x.left));
        const textW = Math.max(...rects.map(x => x.right)) - left;
        const timeW = tr.width + (parseFloat(tcs.marginLeft) || 0) + (parseFloat(tcs.marginRight) || 0);
        const inner = Math.ceil(Math.max(textW, timeW)) + 1;
        const natural = bubble.getBoundingClientRect().width;
        const extra = bs.boxSizing === 'border-box' ? padL + padR + borL + borR : 0;
        const target = inner + extra;
        const natInner = natural - padL - padR - borL - borR;
        if (natInner - inner < 4) { bubble.dataset.ovoFitKey = key; return; } // 差不了几像素就不动

        const lines = new Set(rects.map(x => Math.round(x.top))).size;
        bubble.style.width = target + 'px';
        bubble.dataset.ovoFit = '1';
        // 收完要是字换行变多了，说明量错，退回去
        const after = new Set(lineRects(parts.content).map(x => Math.round(x.top))).size;
        if (after !== lines) { bubble.style.width = ''; delete bubble.dataset.ovoFit; }
        bubble.dataset.ovoFitKey = key;
    }

    function unfit(bubble) {
        if (bubble.dataset.ovoFit) { bubble.style.width = ''; delete bubble.dataset.ovoFit; }
        delete bubble.dataset.ovoFitKey;
    }

    let queued = false;
    function run() {
        queued = false;
        const area = document.getElementById('message-area');
        if (!area || area.offsetParent === null) return;
        const bubbles = area.querySelectorAll('.message-wrapper .message-bubble');
        for (const b of bubbles) {
            try { fitOne(b, area); } catch (e) { /* 一个气泡出错不影响别的 */ }
        }
    }
    function schedule() {
        if (queued) return;
        queued = true;
        requestAnimationFrame(run);
    }
    function refreshAll() {
        const area = document.getElementById('message-area');
        if (area) area.querySelectorAll('.message-bubble[data-ovo-fit-key]').forEach(b => { delete b.dataset.ovoFitKey; });
        schedule();
    }

    let observed = null;
    function attach() {
        const area = document.getElementById('message-area');
        if (!area || observed === area) return;
        observed = area;
        new MutationObserver(schedule).observe(area, { childList: true, subtree: true, characterData: true });
        schedule();
    }

    function init() {
        attach();
        // #message-area 可能晚生成
        if (!observed) {
            const mo = new MutationObserver(() => { attach(); if (observed) mo.disconnect(); });
            mo.observe(document.body, { childList: true, subtree: true });
        }
        window.addEventListener('resize', refreshAll);
        // 换气泡样式：<style> 变了就重量
        new MutationObserver(refreshAll).observe(document.head, { childList: true, subtree: true, characterData: true });
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(refreshAll);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    window.OvoBubbleFit = { refresh: refreshAll };
})();
