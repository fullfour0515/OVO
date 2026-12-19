// --- 发图前的自由裁剪 ---
// 识图 / 拍照选好图以后先进这一页：拖四个角和四条边随便框，框里拖动整块挪，「还原」回到整张。
// 「发送」只发框里那一块；没动过框就原样发整张。动图不裁，照旧直接发。
(function () {
    'use strict';

    const MIN = 40;          // 框最小边长（屏幕像素）
    const HIT = 34;          // 角和边的手指判定范围

    function injectStyle() {
        if (document.getElementById('ovo-crop-style')) return;
        const style = document.createElement('style');
        style.id = 'ovo-crop-style';
        style.textContent = `
.ovo-crop { position: fixed; inset: 0; z-index: 100000; background: #000; display: flex; flex-direction: column; color: #fff; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; -webkit-user-select: none; user-select: none; }
.ovo-crop-top { flex: 0 0 auto; padding: calc(env(safe-area-inset-top, 0px) + 10px) 16px 6px; text-align: center; font-size: 13px; color: rgba(255,255,255,.7); min-height: 20px; }
.ovo-crop-stage { position: relative; flex: 1 1 auto; overflow: hidden; touch-action: none; }
.ovo-crop-stage img { position: absolute; display: block; max-width: none; pointer-events: none; -webkit-user-drag: none; }
.ovo-crop-box { position: absolute; box-sizing: border-box; border: 1.5px solid rgba(255,255,255,.95); box-shadow: 0 0 0 9999px rgba(0,0,0,.55); touch-action: none; cursor: move; }
.ovo-crop-grid { position: absolute; inset: 0; pointer-events: none; background:
  linear-gradient(to right, transparent calc(33.333% - .5px), rgba(255,255,255,.35) calc(33.333% - .5px), rgba(255,255,255,.35) calc(33.333% + .5px), transparent calc(33.333% + .5px), transparent calc(66.666% - .5px), rgba(255,255,255,.35) calc(66.666% - .5px), rgba(255,255,255,.35) calc(66.666% + .5px), transparent calc(66.666% + .5px)),
  linear-gradient(to bottom, transparent calc(33.333% - .5px), rgba(255,255,255,.35) calc(33.333% - .5px), rgba(255,255,255,.35) calc(33.333% + .5px), transparent calc(33.333% + .5px), transparent calc(66.666% - .5px), rgba(255,255,255,.35) calc(66.666% - .5px), rgba(255,255,255,.35) calc(66.666% + .5px), transparent calc(66.666% + .5px)); }
.ovo-crop-h { position: absolute; width: ${HIT}px; height: ${HIT}px; touch-action: none; }
.ovo-crop-h::before { content: ""; position: absolute; border: 0 solid #fff; }
.ovo-crop-h[data-h="nw"] { left: -${HIT / 2}px; top: -${HIT / 2}px; cursor: nwse-resize; }
.ovo-crop-h[data-h="ne"] { right: -${HIT / 2}px; top: -${HIT / 2}px; cursor: nesw-resize; }
.ovo-crop-h[data-h="sw"] { left: -${HIT / 2}px; bottom: -${HIT / 2}px; cursor: nesw-resize; }
.ovo-crop-h[data-h="se"] { right: -${HIT / 2}px; bottom: -${HIT / 2}px; cursor: nwse-resize; }
.ovo-crop-h[data-h="nw"]::before { left: ${HIT / 2 - 3}px; top: ${HIT / 2 - 3}px; width: 20px; height: 20px; border-left-width: 3px; border-top-width: 3px; }
.ovo-crop-h[data-h="ne"]::before { right: ${HIT / 2 - 3}px; top: ${HIT / 2 - 3}px; width: 20px; height: 20px; border-right-width: 3px; border-top-width: 3px; }
.ovo-crop-h[data-h="sw"]::before { left: ${HIT / 2 - 3}px; bottom: ${HIT / 2 - 3}px; width: 20px; height: 20px; border-left-width: 3px; border-bottom-width: 3px; }
.ovo-crop-h[data-h="se"]::before { right: ${HIT / 2 - 3}px; bottom: ${HIT / 2 - 3}px; width: 20px; height: 20px; border-right-width: 3px; border-bottom-width: 3px; }
.ovo-crop-h[data-h="n"], .ovo-crop-h[data-h="s"] { left: ${HIT / 2}px; right: ${HIT / 2}px; width: auto; cursor: ns-resize; }
.ovo-crop-h[data-h="n"] { top: -${HIT / 2}px; } .ovo-crop-h[data-h="s"] { bottom: -${HIT / 2}px; }
.ovo-crop-h[data-h="w"], .ovo-crop-h[data-h="e"] { top: ${HIT / 2}px; bottom: ${HIT / 2}px; height: auto; cursor: ew-resize; }
.ovo-crop-h[data-h="w"] { left: -${HIT / 2}px; } .ovo-crop-h[data-h="e"] { right: -${HIT / 2}px; }
.ovo-crop-h[data-h="n"]::before, .ovo-crop-h[data-h="s"]::before { left: 50%; top: 50%; width: 22px; height: 0; margin-left: -11px; margin-top: -1.5px; border-top-width: 3px; }
.ovo-crop-h[data-h="w"]::before, .ovo-crop-h[data-h="e"]::before { left: 50%; top: 50%; height: 22px; width: 0; margin-top: -11px; margin-left: -1.5px; border-left-width: 3px; }
.ovo-crop-bar { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; padding: 12px 18px calc(env(safe-area-inset-bottom, 0px) + 14px); }
.ovo-crop-bar button { appearance: none; -webkit-appearance: none; border: none; background: none; color: #fff; font-size: 16px; padding: 8px 6px; cursor: pointer; }
.ovo-crop-bar .ovo-crop-reset { color: rgba(255,255,255,.75); font-size: 15px; }
.ovo-crop-bar .ovo-crop-reset[disabled] { opacity: .3; }
.ovo-crop-bar .ovo-crop-send { background: #0a84ff; border-radius: 18px; padding: 8px 20px; font-weight: 600; }`;
        document.head.appendChild(style);
    }

    function loadImage(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('图片打不开'));
            img.src = src;
        });
    }

    // 打开裁剪页。返回 null = 取消；{ rect: null } = 整张；{ rect: {x,y,w,h} } = 原图像素坐标里的框
    function open(src, { label = '' } = {}) {
        injectStyle();
        return new Promise(async resolve => {
            let img;
            try { img = await loadImage(src); } catch (_) { resolve({ rect: null }); return; }
            const nw = img.naturalWidth, nh = img.naturalHeight;
            const root = document.createElement('div');
            root.className = 'ovo-crop';
            root.innerHTML = `<div class="ovo-crop-top"></div><div class="ovo-crop-stage"></div>
<div class="ovo-crop-bar"><button type="button" class="ovo-crop-cancel">取消</button><button type="button" class="ovo-crop-reset" disabled>还原</button><button type="button" class="ovo-crop-send">发送</button></div>`;
            root.querySelector('.ovo-crop-top').textContent = label || '拖四个角或四条边框出要发的部分';
            const stage = root.querySelector('.ovo-crop-stage');
            img.draggable = false;
            stage.appendChild(img);
            const box = document.createElement('div');
            box.className = 'ovo-crop-box';
            box.innerHTML = '<div class="ovo-crop-grid"></div>' + ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(h => `<div class="ovo-crop-h" data-h="${h}"></div>`).join('');
            stage.appendChild(box);
            document.body.appendChild(root);
            const resetBtn = root.querySelector('.ovo-crop-reset');

            // 图片在舞台里的位置（屏幕像素），框也用屏幕像素记，发送时再换算回原图
            let fit = { x: 0, y: 0, w: 1, h: 1 };
            let crop = null;
            const layout = () => {
                const sw = stage.clientWidth, sh = stage.clientHeight;
                const pad = 22;
                const scale = Math.min((sw - pad * 2) / nw, (sh - pad * 2) / nh, 1e9);
                const w = Math.max(1, nw * scale), h = Math.max(1, nh * scale);
                const old = fit;
                fit = { x: (sw - w) / 2, y: (sh - h) / 2, w, h };
                Object.assign(img.style, { left: fit.x + 'px', top: fit.y + 'px', width: w + 'px', height: h + 'px' });
                if (!crop) crop = { ...fit };
                else {
                    // 转屏 / 窗口变了：按比例跟着图走
                    const k = fit.w / old.w;
                    crop = { x: fit.x + (crop.x - old.x) * k, y: fit.y + (crop.y - old.y) * k, w: crop.w * k, h: crop.h * k };
                }
                draw();
            };
            const isFull = () => Math.abs(crop.x - fit.x) < 1 && Math.abs(crop.y - fit.y) < 1 && Math.abs(crop.w - fit.w) < 1 && Math.abs(crop.h - fit.h) < 1;
            const draw = () => {
                Object.assign(box.style, { left: crop.x + 'px', top: crop.y + 'px', width: crop.w + 'px', height: crop.h + 'px' });
                resetBtn.disabled = isFull();
            };

            let drag = null;
            const onDown = e => {
                const handle = e.target.closest('.ovo-crop-h');
                if (!handle && !e.target.closest('.ovo-crop-box')) return;
                e.preventDefault();
                drag = { id: e.pointerId, h: handle ? handle.dataset.h : 'move', sx: e.clientX, sy: e.clientY, start: { ...crop } };
                try { stage.setPointerCapture(e.pointerId); } catch (_) {}
            };
            const onMove = e => {
                if (!drag || e.pointerId !== drag.id) return;
                e.preventDefault();
                const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
                const s = drag.start;
                const minW = Math.min(MIN, fit.w), minH = Math.min(MIN, fit.h);
                let left = s.x, top = s.y, right = s.x + s.w, bottom = s.y + s.h;
                if (drag.h === 'move') {
                    left = Math.min(Math.max(s.x + dx, fit.x), fit.x + fit.w - s.w);
                    top = Math.min(Math.max(s.y + dy, fit.y), fit.y + fit.h - s.h);
                    crop = { x: left, y: top, w: s.w, h: s.h };
                } else {
                    if (drag.h.includes('w')) left = Math.min(Math.max(s.x + dx, fit.x), right - minW);
                    if (drag.h.includes('e')) right = Math.max(Math.min(right + dx, fit.x + fit.w), left + minW);
                    if (drag.h.includes('n')) top = Math.min(Math.max(s.y + dy, fit.y), bottom - minH);
                    if (drag.h.includes('s')) bottom = Math.max(Math.min(bottom + dy, fit.y + fit.h), top + minH);
                    crop = { x: left, y: top, w: right - left, h: bottom - top };
                }
                draw();
            };
            const onUp = e => { if (drag && e.pointerId === drag.id) drag = null; };
            stage.addEventListener('pointerdown', onDown);
            stage.addEventListener('pointermove', onMove);
            stage.addEventListener('pointerup', onUp);
            stage.addEventListener('pointercancel', onUp);
            window.addEventListener('resize', layout);

            const finish = value => {
                window.removeEventListener('resize', layout);
                root.remove();
                resolve(value);
            };
            root.querySelector('.ovo-crop-cancel').addEventListener('click', () => finish(null));
            resetBtn.addEventListener('click', () => { crop = { ...fit }; draw(); });
            root.querySelector('.ovo-crop-send').addEventListener('click', () => {
                if (isFull()) return finish({ rect: null });
                const k = nw / fit.w;
                const x = Math.max(0, Math.round((crop.x - fit.x) * k));
                const y = Math.max(0, Math.round((crop.y - fit.y) * k));
                const w = Math.min(nw - x, Math.round(crop.w * k));
                const h = Math.min(nh - y, Math.round(crop.h * k));
                finish({ rect: { x, y, w, h } });
            });
            requestAnimationFrame(layout);
        });
    }

    // 按框把原图裁下来，交回一张图片 Blob（之后照旧走压缩）
    async function cropToBlob(src, rect, type = 'image/jpeg') {
        const img = await loadImage(src);
        const MAX = 2048;
        const scale = Math.min(1, MAX / Math.max(rect.w, rect.h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(rect.w * scale));
        canvas.height = Math.max(1, Math.round(rect.h * scale));
        const ctx = canvas.getContext('2d');
        const outType = type === 'image/png' ? 'image/png' : 'image/jpeg';
        if (outType === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
        ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height);
        return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('裁剪失败')), outType, 0.92));
    }

    // 选好的文件：先裁，再压缩成要发的 dataURL。取消返回 null。
    async function prepare(file, compressOptions, label) {
        if (!file || file.type === 'image/gif' || typeof compressImage !== 'function') return compressImage(file, compressOptions);
        const url = URL.createObjectURL(file);
        try {
            const result = await open(url, { label });
            if (!result) return null;
            if (!result.rect) return compressImage(file, compressOptions);
            const blob = await cropToBlob(url, result.rect, file.type);
            return compressImage(blob, compressOptions);
        } finally {
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
    }

    window.OvoImageCrop = { open, cropToBlob, prepare };
})();
