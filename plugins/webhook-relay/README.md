# Webhook 推送

给群生成一个推送地址，外部系统（CI、监控、脚本、GitHub）向这个地址发 HTTP 请求，消息就会出现在群里。

需要平台开启 HTTP 服务并配置公网地址：`.env` 里的 `HTTP_PORT` 和 `PUBLIC_URL`。

| 命令 | 说明 |
|---|---|
| `/webhook new [名称]` | 创建推送地址 |
| `/webhook list` | 查看本聊天的推送地址 |
| `/webhook del <名称>` | 删除 |

只有管理员能管理。地址里含有密钥，在群里显示地址的消息 2 分钟后自动删除。

推送方式（`POST` 到推送地址）：

```bash
curl -X POST "$URL" -H 'content-type: application/json' -d '{"text": "<b>部署完成</b>", "parse_mode": "HTML"}'
curl -X POST "$URL" -H 'content-type: text/plain' --data-binary '纯文本消息'
```

- JSON：`text` 必填；`parse_mode` 可选 `HTML` 或 `MarkdownV2`；`silent: true` 静音推送。
- GitHub：把地址填到仓库 Settings → Webhooks，支持 push、pull_request、issues、issue_comment、release、star、workflow_run 等事件，其他事件会被忽略。
- 返回：成功 `200 {"ok": true, "message_id": …}`；地址不存在 404；插件在该聊天被停用 403；每个地址每分钟超过 20 条 429；Bot 已不在群里 410；消息格式错误 400。
