import { CalDavClient } from './caldav.mjs';
import { createCalendarServer, createCalendarTools, JsonStore } from './server.mjs';

const env = process.env;
for (const key of ['PORT', 'MCP_TOKEN', 'ICLOUD_USER', 'ICLOUD_APP_PASSWORD']) if (!env[key]) throw new Error(`缺少 ${key}，请检查 .env`);
const port = Number(env.PORT);
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('PORT 必须是 1–65535 的端口号');
const timeZone = env.TIMEZONE || 'Asia/Taipei';
new Intl.DateTimeFormat('en-US', { timeZone }); // 时区写错直接报错

const caldav = new CalDavClient({ url: env.CALDAV_URL || 'https://caldav.icloud.com/', username: env.ICLOUD_USER, password: env.ICLOUD_APP_PASSWORD });
const tools = createCalendarTools({ caldav, store: new JsonStore(env.DATA_FILE || './data/events.json'), timeZone, calendarName: env.CALENDAR_NAME || '' });
const server = createCalendarServer({ token: env.MCP_TOKEN, allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean), tools });
server.listen(port, env.HOST || '127.0.0.1', () => console.log(`OVO 日历 MCP 已启动（端口 ${port}，路径 /mcp），请通过 HTTPS 反向代理访问。`));
