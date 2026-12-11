// 「压缩上传」开关：放在 API 设置「对话行为」卡里，存在 localStorage。
// 打开后，发往默认主 API 同一域名、超过 2KB 的请求体先 gzip 再发（逻辑在 request-and-stream.js）。
// 只有能解压的服务端才能开：服务端要先解压，并在 CORS 里放行 Content-Encoding。
(function () {
    const KEY = 'ovo_gzip_upload_v1';
    function mount() {
        if (document.getElementById('ovo-gzip-upload-switch')) return true;
        const anchor = document.getElementById('latest-turn-protection-switch');
        const item = anchor && anchor.closest('.kkt-item');
        if (!item) return false;
        const row = document.createElement('div');
        row.className = 'kkt-item';
        row.innerHTML = '<div class="kkt-item-label">压缩上传<span class="api-field-tip">聊天记录先压缩再发，上传快很多；服务器要支持解压才能开，开了发不出去就关掉</span></div>'
            + '<div class="kkt-item-control"><label class="kkt-switch"><input type="checkbox" id="ovo-gzip-upload-switch"><span class="kkt-slider"></span></label></div>';
        item.after(row);
        const input = row.querySelector('input');
        try { input.checked = localStorage.getItem(KEY) === '1'; } catch (_) {}
        input.addEventListener('change', () => {
            try { localStorage.setItem(KEY, input.checked ? '1' : '0'); } catch (_) {}
            if (typeof showToast === 'function') showToast(input.checked ? '压缩上传已开启' : '压缩上传已关闭');
        });
        return true;
    }
    if (mount()) return;
    const observer = new MutationObserver(() => { if (mount()) observer.disconnect(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
})();
