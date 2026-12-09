// Claude 官方账号（OAuth）登录面板：位于 API 设置页最上方。
// 登录动作在 VPS 的 server/oauth 上完成：面板向服务要授权链接 → 在官方页授权 →
// 把页面给出的 code#state 整段粘回面板 → 服务端换令牌、保管、自动续期。
// 聊天走本服务时，请求会被改写成 Claude Code 的形状并经住宅出口发出。
(function () {
    'use strict';

    const STORAGE_KEY = 'ovo_oauth_v1';
    const CARD_ID = 'ovo-oauth-card';
    const defaults = { url: 'https://ovo-oauth.108-174-207-32.sslip.io', token: '' };

    function settings() {
        try { return { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') }; } catch (_) { return { ...defaults }; }
    }
    function saveSettings(value) { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); }

    async function request(route, method = 'GET', body) {
        const s = settings();
        let url;
        try { url = new URL(s.url); } catch (_) { throw new Error('请填写 OAuth 服务地址'); }
        if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('服务地址必须是 https');
        if (!s.token) throw new Error('请填写面板 Token');
        const response = await fetch(url.href.replace(/\/$/, '') + route, {
            method, credentials: 'omit', cache: 'no-store',
            headers: { Authorization: 'Bearer ' + s.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const known = { 401: '面板 Token 不对', 403: '服务器没允许这个网站来源（ALLOWED_ORIGINS）' };
            throw new Error(known[response.status] || data.error?.message || data.error || `服务器返回 ${response.status}`);
        }
        return data;
    }

    function describeStatus(s) {
        if (!s || !s.loggedIn) return s?.requiresLogin ? '登录已失效，重新登录一次就好' : '未登录';
        const parts = [`已登录：${s.email || '（邮箱未知）'}`];
        if (s.plan) parts.push(`套餐：${s.plan}`);
        if (s.organizationName) parts.push(`组织：${s.organizationName}`);
        if (s.expiresAt) parts.push(`令牌到期：${new Date(s.expiresAt).toLocaleString()}（到期前服务会自动续，不用管）`);
        return parts.join('\n');
    }

    function escapeAttr(value) { return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

    // 把主 API 表单切到本服务：服务商选 Claude、地址填服务地址、密钥填面板 Token，再走 OVO 自己的保存
    async function useAsMainLine(status) {
        const s = settings();
        const provider = document.getElementById('api-provider');
        const urlInput = document.getElementById('api-url');
        const keyInput = document.getElementById('api-key');
        const modelSelect = document.getElementById('api-model');
        const form = document.getElementById('api-form');
        if (!provider || !urlInput || !keyInput || !modelSelect || !form) throw new Error('主 API 表单还没加载出来，稍等一下再点');
        provider.value = 'claude';
        provider.dispatchEvent(new Event('change', { bubbles: true })); // change 会把地址重置成官方默认，下面再覆盖回来
        urlInput.value = s.url.replace(/\/$/, '');
        keyInput.value = s.token;
        status.textContent = '正在拉取模型列表…';
        if (typeof window.fetchAndPopulateModels === 'function') {
            try { await window.fetchAndPopulateModels(false); } catch (_) { /* 拉不到就用兜底模型 */ }
        }
        if (!modelSelect.value) {
            const option = document.createElement('option');
            option.value = 'claude-opus-4-6';
            option.textContent = 'claude-opus-4-6';
            modelSelect.appendChild(option);
            modelSelect.value = 'claude-opus-4-6';
        }
        form.requestSubmit();
        return '已把默认主 API 切到 OAuth 线路并保存：服务商 Claude、地址指向 OAuth 服务、密钥是面板 Token';
    }

    function bind() {
        const card = document.getElementById(CARD_ID);
        if (!card) return false;
        if (card.dataset.bound) return true;
        card.dataset.bound = '1';
        const s = settings();
        const urlInput = card.querySelector('[data-k="url"]');
        const tokenInput = card.querySelector('[data-k="token"]');
        const codeInput = card.querySelector('[data-k="code"]');
        const pasteBox = card.querySelector('.ovo-oauth-paste');
        const status = card.querySelector('.ovo-oauth-status');
        const buttons = Object.fromEntries([...card.querySelectorAll('[data-act]')].map(btn => [btn.dataset.act, btn]));
        if (urlInput) urlInput.value = s.url;
        if (tokenInput) tokenInput.value = s.token;

        const read = () => {
            const next = settings();
            if (urlInput) next.url = urlInput.value.trim();
            if (tokenInput) next.token = tokenInput.value.trim();
            saveSettings(next);
            return next;
        };
        const run = async (label, job) => {
            status.textContent = `${label}…`;
            try { status.textContent = await job(); } catch (error) { status.textContent = `${label}失败：${error.message}`; }
        };
        const applyState = state => {
            const loggedIn = !!state?.loggedIn;
            if (buttons.use) buttons.use.hidden = !loggedIn;
            if (buttons.logout) buttons.logout.hidden = !loggedIn;
            if (buttons.login) buttons.login.hidden = loggedIn;
            status.textContent = describeStatus(state);
        };
        const refresh = async () => {
            const current = settings();
            if (!current.url || !current.token) { status.textContent = '先填服务地址和面板 Token，点保存'; return null; }
            const state = await request('/oauth/status');
            applyState(state);
            return state;
        };

        card.addEventListener('click', event => {
            const act = event.target.closest('[data-act]')?.dataset.act;
            if (!act) return;
            if (act === 'save') { read(); run('保存', async () => { await refresh(); return `${describeStatus(await request('/oauth/status'))}`; }); }
            if (act === 'login') {
                read();
                run('打开授权页', async () => {
                    const { url } = await request('/oauth/start', 'POST', {});
                    window.open(url, '_blank', 'noopener');
                    if (pasteBox) pasteBox.hidden = false;
                    if (buttons.exchange) buttons.exchange.hidden = false;
                    if (codeInput) codeInput.focus();
                    return '授权页已在新标签打开。在那边完成登录后，页面会给出一串 code#state，把它整段粘进上面的框，点「完成登录」';
                });
            }
            if (act === 'exchange') {
                read();
                const code = codeInput?.value.trim();
                if (!code) { status.textContent = '先把授权页给出的 code#state 粘进框里'; return; }
                run('完成登录', async () => {
                    const state = await request('/oauth/exchange', 'POST', { code });
                    if (codeInput) codeInput.value = '';
                    if (pasteBox) pasteBox.hidden = true;
                    if (buttons.exchange) buttons.exchange.hidden = true;
                    applyState(state);
                    return `登录成功。\n${describeStatus(state)}`;
                });
            }
            if (act === 'logout') {
                run('退出登录', async () => {
                    await request('/oauth/logout', 'POST', {});
                    applyState({ loggedIn: false });
                    return '已退出登录，服务器上的令牌已抹除';
                });
            }
            if (act === 'use') { read(); run('切换线路', () => useAsMainLine(status)); }
        });

        if (s.url && s.token) refresh().catch(error => { status.textContent = `状态查询失败：${error.message}`; });
        else status.textContent = '先填服务地址和面板 Token，点保存';
        return true;
    }

    if (!bind()) {
        document.addEventListener('DOMContentLoaded', bind, { once: true });
        window.addEventListener('load', bind, { once: true });
        const observer = new MutationObserver(() => { if (bind()) observer.disconnect(); });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (!document.querySelector('link[href="css/modules/oauth.css"]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'css/modules/oauth.css';
        document.head.appendChild(link);
    }

    window.OvoOAuth = { settings, request };
})();
