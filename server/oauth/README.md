# OVO Claude OAuth 服务（server/oauth）

给 OVO 提供「Claude 官方账号（OAuth）」登录与聊天代理：

- 面板（API 设置页最上方）点登录 → 本服务生成 PKCE + state，返回 claude.ai 授权链接；
  她在官方页授权后把 `code#state` 粘回面板，本服务换令牌并保管（`data/credentials.json`，0600）。
- 令牌剩 <5 分钟自动用 refresh_token 续（platform.claude.com，axios UA，复刻 Kelivo）。
- 聊天请求（`POST /v1/messages`，面板 Token 作 x-api-key 或 Bearer）会被改写成
  Claude Code 的请求形状（计费指纹头 + cch、Claude Code 系统块、metadata.user_id、
  工具名 `_` 前缀、Stainless 头、beta 集合、1h 提示缓存断点），再经住宅代理发往 Anthropic；
  响应侧把工具名解码回来。复刻蓝本是 Kelivo 的开源实现（OMP 指纹）。
- **出口铁律**：所有发往 Anthropic 的请求必须经 `PROXY_URL`（本机住宅代理 127.0.0.1:18799）；
  代理不可用就失败，代码里没有直连回退。`PROXY_URL` 缺失时服务拒绝启动。

## 接口（全部要面板 Token：Authorization: Bearer 或 x-api-key）

| 方法与路径 | 作用 |
|---|---|
| `POST /oauth/start` | 开始登录，返回授权 URL |
| `POST /oauth/exchange` | `{code}`（可粘整段 code#state / 回调 URL）换令牌 |
| `GET /oauth/status` | 登录状态（邮箱、套餐、到期时间） |
| `POST /oauth/logout` | 抹除服务器上的凭证 |
| `POST /v1/messages` | 聊天代理（Anthropic 原生形状） |
| `GET /v1/models` | 模型列表（供面板拉取） |

## 运行

```bash
npm run setup -- "https://fullfour0515.github.io,https://ovo.108-174-207-32.sslip.io"  # 生成 .env（含 PANEL_TOKEN）
npm start        # 或 systemd: ovo-oauth.service（端口 8794）
npm test         # 自测：指纹/cch 自洽 + 未登录路径冒烟，不碰真实账号
```

公网入口：`https://ovo-oauth.108-174-207-32.sslip.io`（Caddy → 127.0.0.1:8794）。
