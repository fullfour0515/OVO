# OVO 日历 MCP

让他往珂珂的 iCloud 日历里写日程和信、看她的安排、删他自己写的。走 iCloud 的 CalDAV，写进去的就是她日历里的普通日程，手机、手表、Mac 都会同步。

工具：`calendar_write`（写日程，备注里放信，可设提醒）、`calendar_list`（看某几天的安排）、`calendar_delete`（只能删他自己写的）。

## 部署（VPS，Node 22+，不用装依赖）

```bash
cd server/calendar
npm run setup -- https://你的用户名.github.io   # 生成 .env，不会覆盖已有的
# 编辑 .env：PORT（挑一个空着的）、ICLOUD_USER、ICLOUD_APP_PASSWORD
npm run calendars    # 列出能写的日历，挑一个填进 CALENDAR_NAME
npm test             # 用假的日历服务器自测
npm start
```

- `ICLOUD_APP_PASSWORD` 是在 account.apple.com →「登录与安全」→「App 专用密码」生成的那串，不是 Apple ID 密码。随时可以在那里吊销。只放 .env，别发到任何聊天里。
- 前面套 HTTPS 反向代理，把 `/mcp` 转到这个端口。
- OVO 里新加一个 MCP 连接：地址 `https://你的域名/mcp`，认证选 Bearer，令牌填 .env 里的 `MCP_TOKEN`。
- 他写过的日程记在 `data/events.json`，删除只认这里面的。
