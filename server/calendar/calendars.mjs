// 列出这个 iCloud 账号下能放日程的日历，挑一个填进 CALENDAR_NAME
import { CalDavClient } from './caldav.mjs';

const env = process.env;
if (!env.ICLOUD_USER || !env.ICLOUD_APP_PASSWORD) throw new Error('先在 .env 填好 ICLOUD_USER 和 ICLOUD_APP_PASSWORD');
const caldav = new CalDavClient({ url: env.CALDAV_URL || 'https://caldav.icloud.com/', username: env.ICLOUD_USER, password: env.ICLOUD_APP_PASSWORD });
const calendars = await caldav.discover();
console.log('能写的日历：');
for (const c of calendars) console.log(`- ${c.name}`);
console.log(`\nCALENDAR_NAME 不填就写进第一个（${calendars[0].name}）。`);
