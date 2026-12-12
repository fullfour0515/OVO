// 大图查看器的手势：图片自己缩放，不再让整个页面跟着缩。
// 双击图片放大/还原，两指捏合缩放，放大后单指拖动；点黑色空白处关闭，单击图片也关闭。
// iOS 会无视 user-scalable=no，双击会把整页放大、关闭按钮被挤出屏幕，所以打开和关闭时都把页面缩放复位。
(function () {
    'use strict';

    const MAX = 5;
    const DOUBLE_TAP_MS = 300;
    const TAP_SLOP = 10;

    function resetPageZoom() {
        const meta = document.querySelector('meta[name="viewport"]');
        const vv = window.visualViewport;
        if (!meta || (vv && vv.scale <= 1.01)) return;
        const original = meta.getAttribute('content');
        meta.setAttribute('content', 'width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover');
        setTimeout(() => meta.setAttribute('content', original), 60);
    }

    // 整个应用本来就不打算让页面被缩放：挡掉 iOS 的双击放大和捏合放大。
    const style = document.createElement('style');
    style.textContent = `
        html { touch-action: manipulation; }
        #full-image-modal { touch-action: none; overscroll-behavior: contain; -webkit-user-select: none; user-select: none; }
        #full-image-modal img#full-image-view { -webkit-user-drag: none; will-change: transform; }
        #full-image-modal .full-image-actions, #full-image-modal #full-image-version-switcher { z-index: 6; }
        /* 盖满整个屏幕，不跟着某个页面的高度走；长图也不超出屏幕 */
        #full-image-modal { position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important; }
        #full-image-modal img#full-image-view { max-width: 100vw !important; max-height: 100vh !important; max-height: 100dvh !important; }
        /* 原来是白色半透明按钮，浅色图片上看不见：垫一层深色 */
        #full-image-modal .full-image-actions button { background: rgba(0,0,0,0.5) !important; box-shadow: 0 0 0 1px rgba(255,255,255,0.25), 0 2px 8px rgba(0,0,0,0.35) !important; }
    `;
    document.head.appendChild(style);
    document.addEventListener('gesturestart', e => e.preventDefault(), { passive: false });

    function setup() {
        const modal = document.getElementById('full-image-modal');
        const img = document.getElementById('full-image-view');
        if (!modal || !img || modal.dataset.ovoGestures) return !!modal;
        modal.dataset.ovoGestures = '1';

        let scale = 1, tx = 0, ty = 0;
        const pointers = new Map();
        let pinch = null, pan = null;
        let lastTap = 0, lastTapX = 0, lastTapY = 0;
        let downAt = null, moved = false;
        let tapTimer = null;
        const cancelTap = () => { if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; } };

        function apply(animate) {
            img.style.transition = animate ? 'transform 0.25s ease' : 'none';
            img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
        }

        function clamp() {
            if (scale <= 1.01) { scale = 1; tx = 0; ty = 0; return; }
            const w = img.offsetWidth, h = img.offsetHeight;
            const vw = modal.clientWidth, vh = modal.clientHeight;
            const maxX = Math.max(0, (w * scale - vw) / 2);
            const maxY = Math.max(0, (h * scale - vh) / 2);
            tx = Math.min(maxX, Math.max(-maxX, tx));
            ty = Math.min(maxY, Math.max(-maxY, ty));
        }

        function reset() { scale = 1; tx = 0; ty = 0; pointers.clear(); pinch = null; pan = null; apply(false); }

        // 以屏幕上某一点为中心缩放到 next
        function zoomAt(next, clientX, clientY) {
            const rect = modal.getBoundingClientRect();
            const cx = clientX - rect.left - rect.width / 2;
            const cy = clientY - rect.top - rect.height / 2;
            const k = next / scale;
            tx = cx - (cx - tx) * k;
            ty = cy - (cy - ty) * k;
            scale = next;
            clamp();
        }

        function isControl(target) {
            return !!target.closest('button, .full-image-actions, #full-image-version-switcher');
        }

        function close() {
            const btn = document.getElementById('close-full-image-btn');
            if (btn) btn.click(); else modal.classList.remove('visible');
        }

        modal.addEventListener('pointerdown', e => {
            if (isControl(e.target)) return;
            pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            try { modal.setPointerCapture(e.pointerId); } catch (_) {}
            if (pointers.size === 2) {
                const [a, b] = [...pointers.values()];
                pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
                pan = null; moved = true;
            } else if (pointers.size === 1) {
                downAt = { x: e.clientX, y: e.clientY, t: Date.now(), onImg: e.target === img };
                moved = false;
                pan = scale > 1 ? { x: e.clientX, y: e.clientY, tx, ty } : null;
            }
        });

        modal.addEventListener('pointermove', e => {
            if (!pointers.has(e.pointerId)) return;
            pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > TAP_SLOP) moved = true;
            if (pinch && pointers.size >= 2) {
                const [a, b] = [...pointers.values()];
                const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
                const next = Math.min(MAX, Math.max(1, pinch.scale * dist / pinch.dist));
                const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
                zoomAt(next, mx, my);
                tx += mx - pinch.mx; ty += my - pinch.my;
                pinch.mx = mx; pinch.my = my;
                clamp(); apply(false);
            } else if (pan) {
                tx = pan.tx + (e.clientX - pan.x);
                ty = pan.ty + (e.clientY - pan.y);
                clamp(); apply(false);
            }
        });

        function up(e) {
            if (!pointers.has(e.pointerId)) return;
            pointers.delete(e.pointerId);
            if (pointers.size < 2) pinch = null;
            if (pointers.size === 1) {
                const [p] = [...pointers.values()];
                pan = scale > 1 ? { x: p.x, y: p.y, tx, ty } : null;
                return;
            }
            if (pointers.size > 0) return;
            pan = null;
            if (scale <= 1.01) { scale = 1; tx = 0; ty = 0; apply(true); }
            if (e.type === 'pointercancel' || moved || !downAt) { downAt = null; return; }

            const now = Date.now();
            const isDouble = now - lastTap < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40;
            if (isDouble) {
                lastTap = 0;
                cancelTap();
                if (scale > 1) { scale = 1; tx = 0; ty = 0; } else zoomAt(2.5, e.clientX, e.clientY);
                apply(true);
            } else {
                lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY;
                // 点在图片外的黑色区域、且没放大：马上关闭
                if (!downAt.onImg && scale === 1) { lastTap = 0; close(); }
                // 点图片本身：等一下看是不是双击，不是就关闭（长图铺满屏幕时没有黑边可点）
                else { cancelTap(); tapTimer = setTimeout(() => { tapTimer = null; if (modal.classList.contains('visible')) close(); }, DOUBLE_TAP_MS + 20); }
            }
            downAt = null;
        }
        modal.addEventListener('pointerup', up);
        modal.addEventListener('pointercancel', up);

        // 桌面端：滚轮缩放
        modal.addEventListener('wheel', e => {
            e.preventDefault();
            const next = Math.min(MAX, Math.max(1, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
            zoomAt(next, e.clientX, e.clientY);
            apply(false);
        }, { passive: false });

        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && modal.classList.contains('visible')) close();
        });

        // 打开或关闭时：图片复位、页面缩放复位
        let wasVisible = modal.classList.contains('visible');
        new MutationObserver(() => {
            const visible = modal.classList.contains('visible');
            if (visible === wasVisible) return;
            wasVisible = visible;
            cancelTap();
            reset();
            resetPageZoom();
        }).observe(modal, { attributes: true, attributeFilter: ['class'] });

        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', () => {
                if (modal.classList.contains('visible')) resetPageZoom();
            });
        }
        return true;
    }

    if (!setup()) {
        const tryLater = () => { if (setup()) return; setTimeout(tryLater, 500); };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tryLater);
        else setTimeout(tryLater, 0);
    }

    window.OvoImageViewerGestures = { resetPageZoom };
})();
