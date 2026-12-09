import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

const [origin] = process.argv.slice(2);
if (!origin || new URL(origin).origin !== origin) {
    throw new Error('用法：npm run setup -- https://你的用户名.github.io');
}
const env = [
    '# 监听端口：按 VPS 上空着的端口改，不要和别的服务冲突',
    'PORT=',
    'HOST=127.0.0.1',
    `ALLOWED_ORIGINS=${origin}`,
    '# OVO 和主动消息连这个 MCP 时用的令牌（Bearer）',
    `MCP_TOKEN=${randomBytes(32).toString('hex')}`,
    'DATA_FILE=./data/events.json',
    '',
    '# iCloud：Apple ID 邮箱，和在 account.apple.com「登录与安全 → App 专用密码」里生成的那个密码',
    'ICLOUD_USER=',
    'ICLOUD_APP_PASSWORD=',
    '# 写进哪个日历（日历 App 里看到的名字）；不填写进第一个。npm run calendars 能列出来',
    'CALENDAR_NAME=',
    'TIMEZONE=Asia/Taipei',
    ''
].join('\n');
fs.writeFileSync('.env', env, { flag: 'wx', mode: 0o600 });
console.log('已生成 .env（不会覆盖已有配置）。填好 PORT、ICLOUD_USER、ICLOUD_APP_PASSWORD；MCP_TOKEN 填进 OVO 的 MCP 连接。');
