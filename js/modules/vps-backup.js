// 备份到自己的 VPS：和 GitHub 备份打的是同一个包，传到 server/proactive 上存着，只留最近几份。
// 地址和 Token 用「离线主动消息」里填的那一组，不另外填。
(function () {
    'use strict';

    const STORAGE_KEY = 'ovo_vps_backup_v1';
    const CARD_ID = 'ovo-vps-backup-card';
    // 每片 1,000,000 字节：反向代理（nginx 默认上限 1MB）也收得下
    const PART_BYTES = 1000 * 1000;
    const defaults = { auto: false, interval: 24, lastTime: 0 };
    let busy = false;

    function settings() {
        try { return { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') }; } catch (_) { return { ...defaults }; }
    }
    function save(value) { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); }

    function server() {
        const s = window.OvoProactive?.settings?.() || {};
        let url;
        try { url = new URL(s.url); } catch (_) { throw new Error('先在上面「离线主动消息」里填服务地址'); }
        if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('服务地址必须是 https');
        if (!s.token) throw new Error('先在上面「离线主动消息」里填 Token');
        return { base: url.href.replace(/\/$/, ''), token: s.token };
    }

    async function call(route, options = {}) {
        const { base, token } = server();
        const response = await fetch(base + route, {
            credentials: 'omit', cache: 'no-store', ...options,
            headers: { Authorization: 'Bearer ' + token, ...(options.headers || {}) }
        });
        if (response.ok) return response;
        const data = await response.json().catch(() => ({}));
        const known = { 401: 'Token 不对', 403: '服务器没允许这个网站来源（ALLOWED_ORIGINS）', 404: !data.error || data.error === '接口不存在' ? '服务器还没更新到能收备份的版本' : data.error, 413: '服务器嫌一片太大' };
        throw new Error(known[response.status] || data.error || `服务器返回 ${response.status}`);
    }

    async function sha256Hex(buffer) {
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    function sizeText(bytes) {
        if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
        return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    }

    async function backupNow(onProgress = () => {}) {
        if (busy) throw new Error('上一次备份还没完');
        busy = true;
        try {
            server();
            onProgress('正在打包数据…');
            const blob = await createCompressedBackupBlob({
                onProgress: p => { if (p.processedMessages && p.processedMessages % 500 === 0) onProgress(`正在打包 ${p.processedMessages} 条消息…`); }
            });
            const id = String(Date.now());
            const parts = Math.max(1, Math.ceil(blob.size / PART_BYTES));
            for (let i = 0; i < parts; i++) {
                const buffer = await blob.slice(i * PART_BYTES, (i + 1) * PART_BYTES).arrayBuffer();
                const sha = await sha256Hex(buffer);
                onProgress(parts > 1 ? `正在上传 ${i + 1}/${parts}…` : '正在上传…');
                let lastError;
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        await call(`/backup/${id}/part/${i}?sha256=${sha}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buffer });
                        lastError = null;
                        break;
                    } catch (error) {
                        lastError = error;
                        await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
                    }
                }
                if (lastError) throw lastError;
            }
            onProgress('正在收尾…');
            const done = await (await call(`/backup/${id}/done`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parts, bytes: blob.size })
            })).json();
            const next = settings();
            next.lastTime = Date.now();
            save(next);
            return done;
        } finally { busy = false; }
    }

    async function listBackups() {
        return (await (await call('/backups')).json()).items || [];
    }

    async function restoreLatest(onProgress = () => {}) {
        const items = await listBackups();
        if (!items.length) throw new Error('服务器上还没有备份');
        const latest = items[0];
        const when = new Date(latest.createdAt).toLocaleString();
        if (!confirm(`⚠️ 要用服务器上最新的备份（${when}，${sizeText(latest.bytes)}）覆盖现在所有数据吗？\n此操作不可撤销！`)) return null;
        onProgress('正在下载备份…');
        const archiveBlob = await (await call(`/backup/${latest.id}`)).blob();
        if (archiveBlob.size !== latest.bytes) throw new Error('下载不完整，请再试一次');
        onProgress('正在导入…');
        const info = await inspectBackupArchive(archiveBlob);
        let result;
        if (info.stream) {
            result = await importStreamBackupData(archiveBlob, { onProgress });
        } else {
            const text = await new Response(archiveBlob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
            result = await importBackupData(JSON.parse(text));
        }
        if (!result.success) throw new Error(result.error || '导入失败');
        return result;
    }

    async function autoCheck() {
        const s = settings();
        if (!s.auto || busy || document.visibilityState !== 'visible') return;
        if (Date.now() - (s.lastTime || 0) < (Number(s.interval) || 24) * 3600000) return;
        try { server(); } catch (_) { return; }
        try {
            await backupNow();
            if (typeof showToast === 'function') showToast('已自动备份到你的服务器');
        } catch (error) {
            console.warn('自动备份到服务器失败', error);
            if (typeof showToast === 'function') showToast('自动备份到服务器失败：' + error.message);
        }
        refreshStatus();
    }

    let refreshStatus = () => {};

    function mountCard() {
        if (document.getElementById(CARD_ID)) return true;
        const panel = document.getElementById('magic-room-panel-runtime');
        if (!panel) return false;
        const s = settings();
        const card = document.createElement('div');
        card.id = CARD_ID;
        card.className = 'kkt-group magic-room-card';
        const hours = [6, 12, 24, 48, 72, 168];
        card.innerHTML = `
            <div class="magic-room-card-heading"><h2>备份到我的服务器</h2><p>和 GitHub 备份是同一个包，存在你 VPS 上，只留最近几份。地址和 Token 用上面「离线主动消息」那一组。</p></div>
            <div class="kkt-item"><div class="kkt-item-label">自动备份</div><div class="kkt-item-control"><label class="kkt-switch"><input type="checkbox" data-k="auto" ${s.auto ? 'checked' : ''} aria-label="自动备份到我的服务器"><span class="kkt-slider"></span></label></div></div>
            <div class="kkt-item"><div class="kkt-item-label">多久备份一次</div><div class="kkt-item-control"><select data-k="interval" class="ovo-vps-backup-select">${hours.map(h => `<option value="${h}" ${Number(s.interval) === h ? 'selected' : ''}>${h < 24 ? h + ' 小时' : (h / 24) + ' 天'}</option>`).join('')}</select></div></div>
            <div class="ovo-proactive-actions">
                <button type="button" class="btn btn-primary" data-act="backup">立即备份</button>
                <button type="button" class="btn btn-secondary" data-act="list">看看存了几份</button>
                <button type="button" class="btn btn-secondary" data-act="restore">恢复最新</button>
            </div>
            <pre class="ovo-proactive-status" aria-live="polite"></pre>`;
        const proactiveCard = document.getElementById('ovo-proactive-card');
        if (proactiveCard && proactiveCard.parentNode === panel) proactiveCard.after(card);
        else panel.appendChild(card);

        const status = card.querySelector('.ovo-proactive-status');
        refreshStatus = () => {
            const t = settings().lastTime;
            status.textContent = t ? `上次备份到服务器：${new Date(t).toLocaleString()}` : '还没备份到服务器过';
        };
        refreshStatus();

        card.addEventListener('change', event => {
            const key = event.target.dataset?.k;
            if (!key) return;
            const next = settings();
            next[key] = event.target.type === 'checkbox' ? event.target.checked : Number(event.target.value);
            save(next);
            if (key === 'auto' && next.auto) autoCheck();
        });
        card.addEventListener('click', async event => {
            const act = event.target.closest('[data-act]')?.dataset.act;
            if (!act) return;
            const button = event.target.closest('button');
            button.disabled = true;
            const show = text => { status.textContent = text; };
            try {
                if (act === 'backup') {
                    const r = await backupNow(show);
                    show(`备份好了：${sizeText(r.bytes)}，${new Date().toLocaleString()}`);
                } else if (act === 'list') {
                    show('查询中…');
                    const items = await listBackups();
                    show(items.length ? `服务器上有 ${items.length} 份：\n` + items.map(i => `${new Date(i.createdAt).toLocaleString()}  ${sizeText(i.bytes)}`).join('\n') : '服务器上还没有备份');
                } else if (act === 'restore') {
                    const r = await restoreLatest(show);
                    if (r) {
                        show(`恢复成功！${r.message || ''} 马上刷新。`);
                        setTimeout(() => window.location.reload(), 1500);
                    } else refreshStatus();
                }
            } catch (error) {
                show(`${{ backup: '备份', list: '查询', restore: '恢复' }[act]}失败：${error.message}`);
            } finally { button.disabled = false; }
        });
        return true;
    }

    if (!mountCard()) {
        const observer = new MutationObserver(() => { if (mountCard()) observer.disconnect(); });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    setTimeout(autoCheck, 30000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(autoCheck, 5000); });
    setInterval(autoCheck, 30 * 60000);

    window.OvoVpsBackup = { backupNow, listBackups, restoreLatest, settings };
})();
