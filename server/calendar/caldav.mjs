// 最小的 CalDAV 客户端，够读写 iCloud 日历用：找到日历 → 按时间查日程 → 写一条 → 删一条。不依赖任何包。

const xmlDecode = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const unwrapCdata = s => String(s || '').replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1');

// 不管服务器用什么命名空间前缀（d: / D: / 不带），按本地名找标签
function tagRe(name, flags = 'g') {
    return new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>)`, flags);
}
function first(xml, name) {
    const m = String(xml || '').match(tagRe(name, ''));
    return m ? (m[1] ?? '') : null;
}
function all(xml, name) {
    return [...String(xml || '').matchAll(tagRe(name))].map(m => m[1] ?? '');
}

export class CalDavClient {
    constructor({ url = 'https://caldav.icloud.com/', username, password, fetchImpl = fetch, timeoutMs = 20000 }) {
        if (!username || !password) throw new Error('缺少 iCloud 账号或 App 专用密码');
        this.root = url;
        this.auth = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
        this.fetch = fetchImpl;
        this.timeoutMs = timeoutMs;
        this.calendars = null;
    }

    async request(method, url, { body, depth, headers = {}, ok = [200, 201, 204, 207] } = {}) {
        const response = await this.fetch(url, {
            method,
            headers: { Authorization: this.auth, ...(body ? { 'Content-Type': headers['Content-Type'] || 'application/xml; charset=utf-8' } : {}), ...(depth !== undefined ? { Depth: String(depth) } : {}), ...headers },
            body,
            redirect: 'follow',
            signal: AbortSignal.timeout(this.timeoutMs)
        });
        const text = await response.text();
        if (response.status === 401) throw new Error('iCloud 拒绝登录：检查 Apple ID 和 App 专用密码');
        if (!ok.includes(response.status)) throw new Error(`日历服务器返回 ${response.status}：${text.slice(0, 200)}`);
        return { status: response.status, text, url: response.url || url, headers: response.headers };
    }

    resolve(href, base) {
        return new URL(xmlDecode(href.trim()), base).toString();
    }

    // 账号 → 日历主目录 → 每个能放日程的日历
    async discover() {
        if (this.calendars) return this.calendars;
        const principalBody = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';
        const p = await this.request('PROPFIND', this.root, { body: principalBody, depth: 0 });
        const principalHref = first(first(p.text, 'current-user-principal'), 'href');
        if (!principalHref) throw new Error('找不到日历账号（current-user-principal）');
        const principal = this.resolve(principalHref, p.url);

        const homeBody = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>';
        const h = await this.request('PROPFIND', principal, { body: homeBody, depth: 0 });
        const homeHref = first(first(h.text, 'calendar-home-set'), 'href');
        if (!homeHref) throw new Error('找不到日历主目录（calendar-home-set）');
        const home = this.resolve(homeHref, h.url);

        const listBody = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/></d:prop></d:propfind>';
        const l = await this.request('PROPFIND', home, { body: listBody, depth: 1 });
        const calendars = [];
        for (const response of all(l.text, 'response')) {
            const type = first(response, 'resourcetype') || '';
            if (!tagRe('calendar', '').test(type)) continue;
            const components = first(response, 'supported-calendar-component-set');
            if (components !== null && components.trim() && !/name\s*=\s*["']?VEVENT\b/i.test(components)) continue; // 只放提醒事项的那种不要；iCloud 的属性用单引号
            const href = first(response, 'href');
            if (!href) continue;
            calendars.push({ url: this.resolve(href, l.url), name: xmlDecode(unwrapCdata(first(response, 'displayname') || '')).trim() || '未命名日历' });
        }
        if (!calendars.length) throw new Error('这个账号下没有能放日程的日历');
        this.calendars = calendars;
        return calendars;
    }

    async findCalendar(name) {
        const calendars = await this.discover();
        if (!name) return calendars[0];
        const found = calendars.find(c => c.name === name) || calendars.find(c => c.name.toLowerCase() === String(name).toLowerCase());
        if (!found) throw new Error(`找不到叫「${name}」的日历，现有：${calendars.map(c => c.name).join('、')}`);
        return found;
    }

    // 一段时间里的日程原文：[{ href, ics }]
    async query(calendarUrl, fromUtc, toUtc, { expand = true } = {}) {
        const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
        const range = `start="${stamp(fromUtc)}" end="${stamp(toUtc)}"`;
        const body = `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data>${expand ? `<c:expand ${range}/>` : ''}</c:calendar-data></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range ${range}/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
        let r;
        try { r = await this.request('REPORT', calendarUrl, { body, depth: 1 }); }
        catch (error) {
            if (expand && /返回 (400|403|501)/.test(error.message)) return this.query(calendarUrl, fromUtc, toUtc, { expand: false });
            throw error;
        }
        return all(r.text, 'response').map(response => ({
            href: this.resolve(first(response, 'href') || '', r.url),
            ics: xmlDecode(unwrapCdata(first(response, 'calendar-data') || ''))
        })).filter(item => item.ics.includes('BEGIN:VEVENT'));
    }

    async put(calendarUrl, uid, ics) {
        const url = new URL(`${encodeURIComponent(uid)}.ics`, calendarUrl.endsWith('/') ? calendarUrl : calendarUrl + '/').toString();
        await this.request('PUT', url, { body: ics, headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'If-None-Match': '*' }, ok: [200, 201, 204] });
        return url;
    }

    async remove(url) {
        await this.request('DELETE', url, { ok: [200, 204, 404] });
    }
}
