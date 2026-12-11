import { BackupStore, CaptureStore, createProactiveServer, JsonStateStore, startWakeLoop } from './server.mjs';
import path from 'node:path';

const env = process.env;
for (const key of ['PORT', 'CLIENT_TOKEN', 'ALLOWED_ORIGINS']) if (!env[key]) throw new Error(`缺少 ${key}，请检查 .env`);
const port = Number(env.PORT);
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('PORT 必须是 1–65535 的端口号');

const config = {
    clientToken: env.CLIENT_TOKEN,
    allowedOrigins: env.ALLOWED_ORIGINS.split(',').map(v => v.trim()).filter(Boolean),
    api: { format: env.API_FORMAT || 'openai', url: env.API_URL || '', key: env.API_KEY || '', model: env.MODEL || '', maxTokens: Number(env.MAX_TOKENS || 1024) },
    push: { url: env.PUSH_URL || '', token: env.PUSH_SEND_TOKEN || '', bark: env.BARK_URL || '', openUrl: env.OPEN_URL || '' },
    // 查岗 MCP：填了 MCP_URL 才接，工具用不用由他决定
    mcp: env.MCP_URL ? {
        url: env.MCP_URL, token: env.MCP_TOKEN || '',
        tools: (env.MCP_TOOLS || 'send_notification,await_new_screenshot,get_screenshot,get_phone_status').split(',').map(v => v.trim()).filter(Boolean),
        timeoutMs: Number(env.MCP_TIMEOUT_SECONDS || 600) * 1000,
        maxRounds: Number(env.MAX_TOOL_ROUNDS || 6)
    } : null,
    // 官号通道：经 ovo-oauth 发主动消息，读她聊天那份缓存；没配就只走中转
    official: env.OAUTH_URL && env.OAUTH_TOKEN ? { url: env.OAUTH_URL, token: env.OAUTH_TOKEN } : null,
    checkMinutes: Number(env.CHECK_MINUTES || 5),
    presenceGraceMinutes: Number(env.PRESENCE_GRACE_MINUTES || 10)
};
const store = new JsonStateStore(env.DATA_FILE || './data/state.json');
// OVO 备份：默认放在状态文件旁边的 backups 文件夹，留最近 BACKUP_KEEP 份
const dataFile = env.DATA_FILE || './data/state.json';
const backups = new BackupStore(env.BACKUP_DIR || path.join(path.dirname(dataFile), 'backups'), Number(env.BACKUP_KEEP || 10));
const capture = new CaptureStore(env.CAPTURE_FILE || path.join(path.dirname(dataFile), 'captured-request.json'));
const server = createProactiveServer({ ...config, store, backups, capture });
server.listen(port, env.HOST || '127.0.0.1', () => console.log(`OVO 主动消息服务已启动（端口 ${port}），请通过 HTTPS 反向代理访问。`));
startWakeLoop({ ...config, store, capture });
