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
    `CLIENT_TOKEN=${randomBytes(32).toString('hex')}`,
    'DATA_FILE=./data/state.json',
    '',
    '# 生成消息用的接口：openai（/v1/chat/completions）或 anthropic（/v1/messages）',
    'API_FORMAT=openai',
    'API_URL=',
    'API_KEY=',
    'MODEL=',
    'MAX_TOKENS=1024',
    '',
    '# 多久检查一次（分钟）；网页最后一次在线后多久才算她不在（分钟）',
    'CHECK_MINUTES=5',
    'PRESENCE_GRACE_MINUTES=10',
    '',
    '# 推送：二选一或都填。OVO 推送服务填地址和它的 PUSH_SEND_TOKEN；Bark 填完整地址 https://api.day.app/你的key',
    'PUSH_URL=',
    'PUSH_SEND_TOKEN=',
    'BARK_URL=',
    '# Bark 通知点开后打开的网址（填 OVO 的网址）',
    'OPEN_URL=',
    '',
    '# 查岗 MCP（可选）：填了地址，生成时把下面这些工具交给他，用不用他自己决定',
    'MCP_URL=',
    'MCP_TOKEN=',
    'MCP_TOOLS=send_notification,await_new_screenshot,get_screenshot,get_phone_status',
    '# await_new_screenshot 最多等多久（秒），等不到就告诉他「珂珂没有回应」',
    'MCP_TIMEOUT_SECONDS=600',
    'MAX_TOOL_ROUNDS=6',
    ''
].join('\n');
fs.writeFileSync('.env', env, { flag: 'wx', mode: 0o600 });
console.log('已生成 .env（不会覆盖已有配置）。填好 PORT、API_URL、API_KEY、MODEL 和推送设置；CLIENT_TOKEN 填进 OVO 的「离线主动消息」。');
