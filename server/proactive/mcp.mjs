// 最小的 MCP 客户端（Streamable HTTP）：初始化 → 列工具 → 调工具。不依赖任何包。
// 用来把查岗工具接进主动消息的生成回路：工具给他，用不用由他自己决定。

export class McpClient {
    constructor({ url, token = '', allow = [], timeoutMs = 600000, fetchImpl = fetch }) {
        this.url = url;
        this.token = token;
        this.allow = allow;
        this.timeoutMs = timeoutMs;
        this.fetch = fetchImpl;
        this.nextId = 1;
        this.session = '';
        this.protocol = '';
        this.tools = [];
    }

    headers() {
        return {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
            ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
            ...(this.protocol ? { 'MCP-Protocol-Version': this.protocol } : {})
        };
    }

    async rpc(method, params, { notify = false, timeoutMs = 30000 } = {}) {
        const body = { jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) };
        if (!notify) body.id = this.nextId++;
        const response = await this.fetch(this.url, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
        const session = response.headers.get('mcp-session-id');
        if (session) this.session = session;
        if (notify) { await response.text().catch(() => ''); return null; }
        const raw = await response.text();
        if (!response.ok) throw new Error(`查岗服务返回 ${response.status}：${raw.slice(0, 200)}`);
        const type = response.headers.get('content-type') || '';
        let message = null;
        if (type.includes('text/event-stream')) {
            for (const block of raw.split(/\r?\n\r?\n/)) {
                const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
                if (!data) continue;
                try { const parsed = JSON.parse(data); if (parsed.id === body.id) message = parsed; } catch (_) {}
            }
        } else {
            try { message = JSON.parse(raw); } catch (_) {}
        }
        if (!message) throw new Error('查岗服务的回复看不懂');
        if (message.error) throw new Error(message.error.message || '查岗服务出错');
        return message.result;
    }

    async connect() {
        const init = await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ovo-proactive', version: '1.0.0' } });
        this.protocol = init?.protocolVersion || '2025-06-18';
        await this.rpc('notifications/initialized', undefined, { notify: true });
        const listed = await this.rpc('tools/list', {});
        this.tools = (listed?.tools || []).filter(tool => !this.allow.length || this.allow.includes(tool.name));
        return this.tools;
    }

    // 返回 { text, images: [{ mime, data }], isError }
    async call(name, args) {
        const result = await this.rpc('tools/call', { name, arguments: args || {} }, { timeoutMs: this.timeoutMs });
        const text = [], images = [];
        for (const part of result?.content || []) {
            if (part.type === 'text') text.push(part.text || '');
            else if (part.type === 'image' && part.data) images.push({ mime: part.mimeType || 'image/png', data: part.data });
            else text.push(JSON.stringify(part).slice(0, 2000));
        }
        if (!result?.content?.length && result?.structuredContent) text.push(JSON.stringify(result.structuredContent).slice(0, 4000));
        return { text: text.join('\n').trim(), images, isError: !!result?.isError };
    }

    async close() {
        if (!this.session) return;
        try { await this.fetch(this.url, { method: 'DELETE', headers: this.headers(), signal: AbortSignal.timeout(5000) }); } catch (_) {}
    }
}
