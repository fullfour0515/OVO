# 离线主动消息服务（server/proactive）

OVO 没打开的时候，由这台服务按沉默时长用 API key 生成一条消息，存进收件箱，再通过推送通知手机；OVO 打开时自动把收件箱里的消息收进聊天记录。它和 `server/push`（只负责把通知送到手机）配合使用，也可以只用 Bark。

只保存最新一份聊天快照（最后聊天的那个角色），不按轮累积。不需要 npm 依赖，Node 22 即可。

## 部署

```sh
cd server/proactive
npm run setup -- https://你的用户名.github.io   # 生成 .env，不会覆盖已有的
# 编辑 .env：
#   PORT        选一个空闲端口，不要和别的服务冲突（必填，代码里不写死）
#   API_FORMAT  openai 或 anthropic；API_URL / API_KEY / MODEL 填生成用的接口
#   推送二选一或都填：
#     PUSH_URL=http://127.0.0.1:<push 服务端口>  PUSH_SEND_TOKEN=<push 的 .env 里的 PUSH_SEND_TOKEN>
#     BARK_URL=https://api.day.app/<key>  OPEN_URL=<OVO 网址，点通知打开>
npm test     # 本地自测，不连真实接口
npm start
```

HTTPS 反向代理（Caddy 示例，sslip.io 支持任意前缀子域名）：

```
ovo-proactive.你的IP.sslip.io {
    reverse_proxy 127.0.0.1:<PORT>
}
```

systemd 示例（`/etc/systemd/system/ovo-proactive.service`）：

```
[Unit]
Description=OVO proactive messages
After=network-online.target

[Service]
WorkingDirectory=/opt/ovo/server/proactive
ExecStart=/usr/bin/node --env-file=.env start.mjs
Restart=always
User=ovo

[Install]
WantedBy=multi-user.target
```

保留 `.env` 和 `data/state.json`，不要提交到仓库（`.gitignore` 已排除）。

## OVO 里设置

魔法屋 → 运行与通知 → 离线主动消息：开启，填服务地址（https 子域名）和 `.env` 里的 `CLIENT_TOKEN`，设沉默时长、每天上限、免打扰时段，点「保存并同步」。之后和角色聊一句，快照就会同步上去。「现在发一条试试」会立刻生成一条并推送，用来验证整条链路。

## 查岗工具（可选）

在 `.env` 填 `MCP_URL`（例如 `http://127.0.0.1:18770/mcp`）和 `MCP_TOKEN`，生成主动消息时会把 `MCP_TOOLS` 里列的工具交给他（默认 send_notification、await_new_screenshot、get_screenshot、get_phone_status），并在提示语后加一句「想确认她在干嘛，可以查岗；查不到就当她没回应」。调不调由他决定。

- `await_new_screenshot` 等不到新图（超过 `MCP_TIMEOUT_SECONDS`，或出错）时，工具结果就是「珂珂没有回应」，不算错误。
- 一次生成最多来回 `MAX_TOOL_ROUNDS` 轮，最后一轮不再给工具。
- 查岗服务连不上时照常生成，只是不带工具。
- 「查看状态」会显示他上次查了什么。

## 规则

- 每隔 `CHECK_MINUTES`（默认 5）分钟检查一次。同时满足才发：开关开着、OVO 已离开超过 `PRESENCE_GRACE_MINUTES`（默认 10）分钟、不在免打扰时段、今天没到上限、距离最后一条消息 / 她最后在线 / 上一条主动消息都超过沉默时长。
- OVO 开着时每分钟心跳一次，这段时间服务不会发，避免和网页里的主动消息重复。
- 生成失败 30 分钟内不再试，原因可在「查看状态」里看到。
- 还没被看到的主动消息会带进下一次生成，避免重复同一句。
- 叫醒他的那段话在 OVO 设置里改，`{间隔}` 会换成过了多久。不管怎么改，服务都会在后面加一句：不想发就只输出 `[不发]`。
- 他选了不发：不进收件箱、不推送、不算今天的条数，沉默计时从这一刻重新算；下次叫醒时会告诉他上次选了不发。「查看状态」里能看到他当时的思考。

## 接口（`ovo-proactive-v1`，全部 `Authorization: Bearer CLIENT_TOKEN`）

| 接口 | 用途 |
| --- | --- |
| `POST /sync` | `{ snapshot?, settings? }`。snapshot：`chatId, charName, systemPrompt, messages[{role, content}], lastMessageAt`，替换旧快照；settings：`enabled, silenceMinutes, dailyCap, quietStart, quietEnd, timezone` |
| `POST /heartbeat` | OVO 在线 |
| `GET /inbox` | `{ items: [{ id, chatId, text, createdAt }] }`，text 是模型原始输出，由 OVO 按自己的格式解析 |
| `POST /ack` | `{ ids }`，取走后并进快照 |
| `GET /status` | 当前状态、为什么还没发、上次运行结果 |
| `POST /trigger` | 立刻生成一条（测试用，计入当天上限） |
