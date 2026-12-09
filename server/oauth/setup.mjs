import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

const [origins] = process.argv.slice(2);
if (!origins) {
    throw new Error('用法：npm run setup -- "https://你的用户名.github.io,https://ovo.你的服务器.sslip.io"');
}
for (const origin of origins.split(',')) {
    if (new URL(origin.trim()).origin !== origin.trim()) throw new Error(`来源不合法：${origin}`);
}
const env = [
    '# 监听端口：按 VPS 上空着的端口改，不要和别的服务冲突',
    'PORT=8794',
    'HOST=127.0.0.1',
    `ALLOWED_ORIGINS=${origins}`,
    `PANEL_TOKEN=${randomBytes(32).toString('base64url')}`,
    'CREDENTIALS_FILE=./data/credentials.json',
    '',
    '# 住宅代理入口：发往 Anthropic 的请求全部经它出站；留空服务会拒绝启动（fail closed）',
    'PROXY_URL=http://127.0.0.1:18799',
    ''
].join('\n');
fs.writeFileSync('.env', env, { flag: 'wx', mode: 0o600 });
console.log('已生成 .env（不会覆盖已有配置）。PANEL_TOKEN 填进 OVO 的「Claude 官方账号（OAuth）」面板。');
