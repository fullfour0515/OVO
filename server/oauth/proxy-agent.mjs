// 经本机住宅代理（HTTP CONNECT）出站的 https.Agent。
// 所有发往 Anthropic 的请求都必须走这个 agent：代理不可用时连接直接失败，
// 代码里不存在任何直连回退路径（fail closed）。
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export class HttpProxyAgent extends https.Agent {
    constructor(proxyUrl) {
        // 不开 keep-alive：复用被代理/官方闲置关闭的陈旧 socket 会踩 ECONNRESET
        // （socket hang up），间歇使用时尤其明显。每次请求都走新连接。
        super({ keepAlive: false, maxSockets: 8 });
        this.proxy = new URL(proxyUrl);
        if (this.proxy.protocol !== 'http:') throw new Error('PROXY_URL 只支持 http:// 代理地址');
    }

    createConnection(options, callback) {
        const targetHost = options.host;
        const targetPort = options.port || 443;
        const req = http.request({
            host: this.proxy.hostname,
            port: this.proxy.port || 80,
            method: 'CONNECT',
            path: `${targetHost}:${targetPort}`,
            headers: { Host: `${targetHost}:${targetPort}` },
            timeout: 15000,
        });
        let settled = false;
        const fail = error => {
            if (settled) return;
            settled = true;
            callback(error);
        };
        req.once('connect', (res, socket) => {
            if (res.statusCode !== 200) {
                socket.destroy();
                fail(new Error(`住宅代理 CONNECT 失败（${res.statusCode}），已按 fail closed 中止`));
                return;
            }
            const tlsSocket = tls.connect({ socket, servername: options.servername || targetHost });
            tlsSocket.once('secureConnect', () => {
                if (settled) return;
                settled = true;
                callback(null, tlsSocket);
            });
            tlsSocket.once('error', fail);
        });
        req.once('timeout', () => {
            req.destroy();
            fail(new Error('住宅代理连接超时，已按 fail closed 中止'));
        });
        req.once('error', fail);
        req.end();
    }
}
