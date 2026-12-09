import path from 'node:path';
import { createOAuthServer, CredentialStore, SettingsStore } from './server.mjs';

const env = process.env;
for (const key of ['PORT', 'PANEL_TOKEN', 'ALLOWED_ORIGINS', 'PROXY_URL']) if (!env[key]) throw new Error(`缺少 ${key}，请检查 .env`);
const port = Number(env.PORT);
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('PORT 必须是 1–65535 的端口号');

const credentialsFile = path.resolve(env.CREDENTIALS_FILE || './data/credentials.json');
const settingsFile = path.resolve(env.SETTINGS_FILE || './data/settings.json');
const server = createOAuthServer({
    panelToken: env.PANEL_TOKEN,
    allowedOrigins: env.ALLOWED_ORIGINS.split(',').map(v => v.trim()).filter(Boolean),
    proxyUrl: env.PROXY_URL,
    store: new CredentialStore(credentialsFile),
    settingsStore: new SettingsStore(settingsFile),
});
server.listen(port, env.HOST || '127.0.0.1', () => console.log(`OVO Claude OAuth 服务已启动（端口 ${port}），请通过 HTTPS 反向代理访问。`));
