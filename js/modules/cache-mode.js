// --- 缓存友好模式 + 手动上下文起点 ---
// 缓存友好模式（API 设置 → 主模型，在「时间感知加强」下面，存本机 localStorage）开着时：
//   - 系统提示词里不再放每分钟都在变的当前时间和天气，只留时区这种固定信息；
//   - 每轮最后一条用户消息末尾带它自己发出时的 <current_time>（Kelivo 的做法），发出后不再变；
//   - 天气变了才在那条用户消息末尾带一次 <environment>，记在消息上，之后原样重发。
// 上下文起点（长按消息）：设了起点就不再按条数滚动，从起点开始的消息全部发送，直到你重新标记。
(function () {
    'use strict';

    const STORAGE_KEY = 'ovo_cache_friendly_mode';
    const SWITCH_ID = 'ovo-cache-mode-switch';
    const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    function enabled() {
        try { return localStorage.getItem(STORAGE_KEY) !== '0'; } catch (_) { return true; }
    }

    function setEnabled(value) {
        try { localStorage.setItem(STORAGE_KEY, value ? '1' : '0'); } catch (_) { /* 写不进去就保持默认开 */ }
    }

    const pad = n => String(n).padStart(2, '0');

    // 按时区取年月日时分秒；时区无效时退回本机时间。
    function partsIn(date, timeZone) {
        if (timeZone) {
            try {
                const fmt = new Intl.DateTimeFormat('en-US', {
                    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
                    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short'
                });
                const p = {};
                fmt.formatToParts(date).forEach(part => { p[part.type] = part.value; });
                const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
                return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second, wd: p.weekday, offsetMin: Math.round((asUtc - date.getTime()) / 60000) };
            } catch (_) { /* 落到本机时间 */ }
        }
        return {
            y: String(date.getFullYear()), mo: pad(date.getMonth() + 1), d: pad(date.getDate()),
            h: pad(date.getHours()), mi: pad(date.getMinutes()), s: pad(date.getSeconds()),
            wd: WEEKDAYS[date.getDay()], offsetMin: -date.getTimezoneOffset()
        };
    }

    function userTimeZone(chat) {
        return chat && chat.myEnableDynamicTimezone && chat.myTimezone ? chat.myTimezone : '';
    }

    function timeTag(timestamp, chat) {
        const p = partsIn(new Date(Number(timestamp) || Date.now()), userTimeZone(chat));
        const sign = p.offsetMin < 0 ? '-' : '+';
        const abs = Math.abs(p.offsetMin);
        return `<current_time>${p.wd} ${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi}:${p.s} (UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)})</current_time>`;
    }

    // 只给「一串连续用户消息里的最后一条」带时间，避免每个小气泡都挂一个标签。
    function suffixFor(chat, chatType, msg, nextMsg) {
        if (!enabled() || chatType !== 'private' || !msg || msg.role !== 'user') return '';
        if (nextMsg && nextMsg.role === 'user') return '';
        if (!msg.timestamp) return '';
        return `\n\n${msg.cacheEnv ? msg.cacheEnv + '\n' : ''}${timeTag(msg.timestamp, chat)}`;
    }

    // 天气变了才记到这轮最后一条用户消息上；记过的消息不再改。
    function stampEnvironment(chat, historySlice, envText) {
        if (!envText || !chat || !Array.isArray(chat.history)) return false;
        let target = null;
        for (let i = historySlice.length - 1; i >= 0; i--) {
            if (historySlice[i] && historySlice[i].role === 'user') { target = historySlice[i]; break; }
        }
        if (!target || target.cacheEnv) return false;
        const original = chat.history.find(m => m.id === target.id);
        if (!original || original.cacheEnv) return false;
        let previous = '';
        for (let i = chat.history.length - 1; i >= 0; i--) {
            if (chat.history[i].cacheEnv) { previous = chat.history[i].cacheEnv; break; }
        }
        if (previous === envText) return false;
        original.cacheEnv = envText;
        target.cacheEnv = envText;
        return true;
    }

    // ---------- 上下文起点 ----------

    function contextStartIndex(chat) {
        const start = chat && chat.contextStart;
        if (!start || !Array.isArray(chat.history)) return -1;
        if (start.id) {
            const byId = chat.history.findIndex(m => m && m.id === start.id);
            if (byId !== -1) return byId;
        }
        const at = Number(start.at) || 0;
        const byTime = chat.history.findIndex(m => m && (Number(m.timestamp) || 0) >= at);
        return byTime === -1 ? chat.history.length : byTime;
    }

    function startMessageId(chat) {
        const index = contextStartIndex(chat);
        return index >= 0 && chat.history[index] ? chat.history[index].id : '';
    }

    async function persist(chat) {
        try {
            if (typeof saveCharacter === 'function') await saveCharacter(chat.id);
            else if (typeof saveCurrentChat === 'function') await saveCurrentChat();
        } catch (error) { console.warn('[CacheMode] 保存上下文起点失败:', error); }
        if (typeof renderMessages === 'function') {
            try { renderMessages(false, false); } catch (_) { /* 下次进聊天会重绘 */ }
        }
    }

    function menuItems(chat, message) {
        if (!chat || !message || !Array.isArray(chat.history)) return [];
        const items = [];
        const isStart = startMessageId(chat) === message.id;
        const isNewest = chat.history[chat.history.length - 1] === message;
        if (isStart) {
            items.push({ label: '取消上下文起点', action: async () => {
                delete chat.contextStart;
                await persist(chat);
                if (typeof showToast === 'function') showToast('已取消，恢复按条数滚动');
            } });
        } else {
            items.push({ label: '从这条开始算上下文', action: async () => {
                chat.contextStart = { id: message.id, at: Number(message.timestamp) || Date.now() };
                await persist(chat);
                if (typeof showToast === 'function') showToast('上下文从这条开始，之前的不再发送');
            } });
        }
        if (isNewest) {
            items.push({ label: '清空上下文', action: async () => {
                chat.contextStart = { id: '', at: (Number(message.timestamp) || Date.now()) + 1 };
                await persist(chat);
                if (typeof showToast === 'function') showToast('已清空，下一条消息开始新的上下文');
            } });
        }
        return items;
    }

    function dividerFor(chat, msg) {
        if (!chat || !msg || !chat.contextStart || startMessageId(chat) !== msg.id) return null;
        const el = document.createElement('div');
        el.className = 'message-wrapper system-notification ovo-context-start';
        el.innerHTML = '<div class="system-notification-bubble" style="background-color: transparent; color: #999; font-size: 12px; padding: 2px 8px;">—— 上下文从这里开始 ——</div>';
        return el;
    }

    // ---------- 设置开关（API 设置 → 主模型，插在「时间感知加强」下面） ----------

    function mountSwitch() {
        const existing = document.getElementById(SWITCH_ID);
        if (existing) { existing.checked = enabled(); return true; }
        const anchor = document.getElementById('time-perception-switch');
        const row = anchor && anchor.closest('.kkt-item');
        if (!row) return false;
        const item = document.createElement('div');
        item.className = 'kkt-item';
        item.innerHTML =
            '<div class="kkt-item-label" style="display:block; min-width:0;">缓存友好模式' +
            '<p class="kkt-item-hint">时间和天气跟着每条消息走，系统提示词不再每轮变化，提示词缓存才能命中</p></div>' +
            '<div class="kkt-item-control"><label class="kkt-switch">' +
            `<input type="checkbox" id="${SWITCH_ID}"><span class="kkt-slider"></span>` +
            '</label></div>';
        row.parentNode.insertBefore(item, row.nextSibling);
        const input = item.querySelector('input');
        input.checked = enabled();
        input.addEventListener('change', () => {
            setEnabled(input.checked);
            if (typeof showToast === 'function') showToast(input.checked ? '已开启缓存友好模式' : '已关闭缓存友好模式');
        });
        return true;
    }

    if (!mountSwitch()) {
        document.addEventListener('DOMContentLoaded', mountSwitch, { once: true });
        window.addEventListener('load', mountSwitch, { once: true });
    }

    // Request messages that come from chat history. Kept out of band so nothing extra is serialized.
    const historyMessages = new WeakSet();
    function markHistory(message) {
        if (message && typeof message === 'object') historyMessages.add(message);
    }
    function isHistory(message) {
        return !!message && typeof message === 'object' && historyMessages.has(message);
    }

    // Anthropic prompt caching: one breakpoint at the end of the system prompt and one at the end of
    // the last chat-history block. Injected triggers and prefills after that point change every turn,
    // so they stay outside the cached prefix.
    function applyAnthropicBreakpoints(body, historyMark) {
        if (!enabled() || !body || typeof body !== 'object') return body;
        if (JSON.stringify(body).includes('"cache_control"')) return body;
        const marker = { type: 'ephemeral' };
        if (typeof body.system === 'string' && body.system.trim()) {
            body.system = [{ type: 'text', text: body.system, cache_control: marker }];
        } else if (Array.isArray(body.system) && body.system.length) {
            const last = body.system[body.system.length - 1];
            if (last && last.type === 'text') last.cache_control = marker;
        }
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const target = historyMark && messages[historyMark.message];
        if (!target) return body;
        if (typeof target.content === 'string') {
            if (!target.content) return body;
            target.content = [{ type: 'text', text: target.content }];
        }
        if (!Array.isArray(target.content)) return body;
        const index = Math.min(historyMark.part, target.content.length - 1);
        const part = target.content[index];
        if (part && typeof part === 'object' && !(part.type === 'text' && !part.text)) part.cache_control = marker;
        return body;
    }

    window.OvoCacheMode = { enabled, timeTag, suffixFor, stampEnvironment, contextStartIndex, startMessageId, menuItems, dividerFor, markHistory, isHistory, applyAnthropicBreakpoints };
})();
