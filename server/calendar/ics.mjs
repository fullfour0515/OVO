// 日程的 iCalendar 文本：拼一条 VEVENT、解析日历服务器回来的 VEVENT。不依赖任何包。

const pad = n => String(n).padStart(2, '0');

// 某个时区在某一刻比 UTC 快多少分钟
export function offsetMinutes(utcMs, timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(utcMs)).map(p => [p.type, p.value]));
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

// 本地时间（年月日时分）在某时区对应的 UTC 毫秒
export function zonedToUtc(y, mo, d, h, mi, timeZone) {
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    let utc = guess - offsetMinutes(guess, timeZone) * 60000;
    utc = guess - offsetMinutes(utc, timeZone) * 60000; // 夏令时边上再校一次
    return utc;
}

export function localParts(utcMs, timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short'
    }).formatToParts(new Date(utcMs)).map(p => [p.type, p.value]));
    return parts;
}

const WEEK = { Sun: '周日', Mon: '周一', Tue: '周二', Wed: '周三', Thu: '周四', Fri: '周五', Sat: '周六' };
export function formatLocal(utcMs, timeZone, allDay = false) {
    const p = localParts(utcMs, timeZone);
    return `${p.year}-${p.month}-${p.day} ${WEEK[p.weekday] || ''}${allDay ? ' 全天' : ` ${p.hour}:${p.minute}`}`;
}

// 他给的时间：「2026-12-10 15:00」「2026-12-10T15:00」按她的时区算；带 Z 或 +08:00 的照原样；只有日期就是全天
export function parseWhen(value, timeZone) {
    const text = String(value || '').trim();
    let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return { allDay: true, y: +m[1], mo: +m[2], d: +m[3] };
    m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i);
    if (!m) throw new Error(`看不懂的时间：${text}，请用「2026-12-10 15:00」或「2026-12-10」`);
    const [, y, mo, d, h, mi, zone] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31 || +h > 23 || +mi > 59) throw new Error(`不存在的时间：${text}`);
    if (zone) {
        const iso = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${mi}:00${zone.toUpperCase() === 'Z' ? 'Z' : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone}`;
        return { allDay: false, utc: Date.parse(iso) };
    }
    return { allDay: false, utc: zonedToUtc(+y, +mo, +d, +h, +mi, timeZone) };
}

export const utcStamp = ms => {
    const t = new Date(ms);
    return `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}Z`;
};
const dateStamp = (y, mo, d) => `${y}${pad(mo)}${pad(d)}`;

function escapeText(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}
function unescapeText(value) {
    return String(value ?? '').replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

// 每行不超过 75 个字节，按 UTF-8 折行，不把一个汉字切成两半
function fold(line) {
    const bytes = Buffer.from(line, 'utf8');
    if (bytes.length <= 75) return line;
    const out = [];
    let current = '', size = 0, limit = 75;
    for (const ch of line) {
        const n = Buffer.byteLength(ch, 'utf8');
        if (size + n > limit) { out.push(current); current = ''; size = 0; limit = 74; }
        current += ch; size += n;
    }
    out.push(current);
    return out.join('\r\n ');
}

// 拼一条日程。start/end 是 parseWhen 的结果
export function buildEvent({ uid, title, start, end, notes = '', location = '', alarmMinutes = null, author = '', now = Date.now() }) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OVO//calendar-mcp//ZH', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
        `UID:${uid}`, `DTSTAMP:${utcStamp(now)}`, `CREATED:${utcStamp(now)}`, `LAST-MODIFIED:${utcStamp(now)}`];
    if (start.allDay) {
        lines.push(`DTSTART;VALUE=DATE:${dateStamp(start.y, start.mo, start.d)}`);
        const endDay = end?.allDay ? new Date(Date.UTC(end.y, end.mo - 1, end.d + 1)) : new Date(Date.UTC(start.y, start.mo - 1, start.d + 1));
        lines.push(`DTEND;VALUE=DATE:${dateStamp(endDay.getUTCFullYear(), endDay.getUTCMonth() + 1, endDay.getUTCDate())}`);
    } else {
        lines.push(`DTSTART:${utcStamp(start.utc)}`, `DTEND:${utcStamp(end && !end.allDay ? end.utc : start.utc + 30 * 60000)}`);
    }
    lines.push(`SUMMARY:${escapeText(title)}`);
    if (notes) lines.push(`DESCRIPTION:${escapeText(notes)}`);
    if (location) lines.push(`LOCATION:${escapeText(location)}`);
    if (author) lines.push(`X-OVO-AUTHOR:${escapeText(author)}`);
    if (alarmMinutes !== null && alarmMinutes !== undefined && Number.isFinite(Number(alarmMinutes))) {
        const minutes = Math.max(0, Math.round(Number(alarmMinutes)));
        // 全天日程的提醒按当天 0 点往前算，0 分钟就改成当天早上 9 点
        const trigger = start.allDay && minutes === 0 ? 'PT9H' : `-PT${minutes}M`;
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(title)}`, `TRIGGER:${trigger}`, 'END:VALARM');
    }
    lines.push('END:VEVENT', 'END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
}

function readTime(prop, timeZone) {
    if (!prop) return null;
    const value = prop.value.trim();
    const tzid = (prop.params.match(/TZID=("?)([^;:"]+)\1/i) || [])[2];
    let m = value.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m || /VALUE=DATE(?!-)/i.test(prop.params)) {
        m = m || value.match(/^(\d{4})(\d{2})(\d{2})/);
        return { allDay: true, utc: zonedToUtc(+m[1], +m[2], +m[3], 0, 0, timeZone) };
    }
    m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
    if (!m) return null;
    if (m[7]) return { allDay: false, utc: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) };
    let zone = timeZone;
    if (tzid) { try { new Intl.DateTimeFormat('en-US', { timeZone: tzid }); zone = tzid; } catch (_) {} }
    return { allDay: false, utc: zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], zone) };
}

// 把一份日历文本里的每条 VEVENT 拆出来（展开过的重复日程会有好几条）
export function parseEvents(text, timeZone) {
    const lines = String(text || '').replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
    const events = [];
    let current = null, depth = 0;
    for (const line of lines) {
        if (/^BEGIN:VEVENT$/i.test(line)) { current = {}; depth = 0; continue; }
        if (!current) continue;
        if (/^BEGIN:/i.test(line)) { depth++; continue; }
        if (/^END:VEVENT$/i.test(line)) { events.push(current); current = null; continue; }
        if (/^END:/i.test(line)) { depth = Math.max(0, depth - 1); continue; }
        if (depth) continue; // 跳过提醒等子块
        const m = line.match(/^([A-Za-z0-9-]+)((?:;[^:]*)?):(.*)$/);
        if (!m) continue;
        const name = m[1].toUpperCase();
        if (!(name in current)) current[name] = { params: m[2] || '', value: m[3] };
    }
    return events.map(raw => {
        const start = readTime(raw.DTSTART, timeZone);
        const end = readTime(raw.DTEND, timeZone);
        return {
            uid: raw.UID?.value || '',
            title: unescapeText(raw.SUMMARY?.value || '（无标题）'),
            notes: unescapeText(raw.DESCRIPTION?.value || ''),
            location: unescapeText(raw.LOCATION?.value || ''),
            author: unescapeText(raw['X-OVO-AUTHOR']?.value || ''),
            recurrence: raw['RECURRENCE-ID'] ? raw['RECURRENCE-ID'].value : '',
            repeats: !!raw.RRULE,
            start, end
        };
    }).filter(event => event.start);
}
