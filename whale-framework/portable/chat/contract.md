# 接入现有伙伴小窗

便携聊天复用现有控制台桥接和 DSH。主人会话从桥接的 `config.json` 或便携配置读取。本地服务读取控制台令牌，浏览器只拿当次便携解锁会话。

- `GET http://127.0.0.1:3100/api/panel/conn` 用于检查桥接是否响应。
- `POST http://127.0.0.1:3100/api/console/notify-ai` 用 `x-console-token` 鉴权，JSON 请求为 `{key:"private:<ownerQQ>",message:<text>,replyTo:"console"}`。HTTP 200 且 `ok:true` 表示桥接已接收。未知的投递结果保留待核对。
- 默认按字节偏移读取 `%USERPROFILE%\.dsh\see-now\chat.jsonl`，只解析换行结束的 UTF-8 记录。existing-bridge 模式只显示带 `replyTo:"console"`、`source:"console"` / `source:"cetvia-console"`，或与 notify-ai 回执 `requestId` 匹配的行；没有来源关联字段的共享 QQ 记录会隐藏，并提示来源未确认。助手回复只在具备上述关联标记时算作本轮回复。
- 初次加载最多扫描尾部 256 KiB，最多保留最近 100 条可显示记录。日志轮换或截断后重新读取。面板发送的临时回显会在短时间内与对应的、已确认来源的日志行合并，避免同一消息显示两次。

桥接确认接收后，页面最多观察 30 秒。只有 `requestId` 与该次 notify-ai 回执一致的助手记录才算本次回复。没有可关联的新回复时显示「已送达，可能不回」，用户可以继续发送；未标记来源的 QQ 消息不会显示，也不会被当成回复。桥接明确拒绝时显示送达失败并保留草稿，连接中断等结果不明的提交显示待核对。便携端在同一次提交和观察期间拦住重复回车或点击，每次提交只调用一次现有接口。

桥接不提供这条消息会不会收到回复的承诺。日志缺少来源标记或回执请求编号时，Cetvia 无法判断新增记录属于 QQ 还是控制台，因此会隐藏它而不猜测。若需要显示这类旧记录，桥接日志必须提供稳定的来源或请求关联字段。

页面中刚提交的文字只保留到本次打开的页面。便携进程只读聊天日志，也不创建独立对话记录。人格、记忆、上下文和工具仍由现有 DSH 链路处理。

## 增量刷新与页面保留

聊天页第一次请求 `GET /chat/api/state?cursor=`，返回完整的最近记录、`reset:true` 和不透明的 `cursor`。之后请求 `GET /chat/api/state?cursor=<上次游标>`，只返回新增的 `messages`，并带 `reset:false`。没有新行时 `messages:[]`，前端保留已有记录、草稿和滚动位置。日志轮换、改写、游标过旧或服务重启时，服务端明确返回 `reset:true` 与最新完整投影。游标只保存在当前服务进程内，最多 128 份有界指纹快照，并按已解锁的浏览器会话隔离；不会把桥接令牌放进游标。未带游标的旧调用仍返回原本的完整状态，兼容已有客户端。

底层文件读取继续使用原有字节偏移游标，不因切回页面重新打开全量历史。桌面保留聊天 WebContents 时，切页本身不会重新加载 HTML。聊天页面的 focus/visibility 与 `cetvia:chat-resume` 事件在最近成功读取不足 60 秒且没有提交或表情更新的脏标记时，不会额外立即刷新；正常的定时增量轮询仍继续运行，保证消息接收。超过 60 秒、已锁定后重新解锁或出现本地提交时，恢复会使用现有游标增量核对，服务端需要重置时才取完整投影。

## 0.2.6 三态与收藏缩略图

existing-bridge 模式每次正常增量状态轮询同时读取 `GET /api/console/turn-state?key=private:<配置中的主人QQ>`，使用后端内存中的 `x-console-token`。只接受对应 key 的 `delivered`、`thinking`、`channel_down`，经本机聊天状态投影为 `turnState`。聊天顶栏分别显示「已送达」「<显示名>正在说…」「通道断了·正在重连」。通道失败、失效令牌和不合法响应显示通道断开并保留历史与草稿，正常轮询负责重连；切回页面仍复用原页面状态，60 秒内不额外请求。三态用于显示桥接回合状态，消息的已接收/失败/结果未知去重规则继续保留。

## 个性化（0.2.12）

聊天服务每次增量状态轮询动态读取当前实例的 `local/cetvia-profile.json`。缺失、损坏或老配置缺字段均回退空配置，空名称显示「伙伴」。配置文件由桌面端在首次启动创建，聊天端只读。

`GET /chat/api/profile` 与聊天状态使用同一个本机来源检查和会话鉴权，返回 `{ok,profile:{name,subtitle,birthday,avatar},displayName,revision}`。`avatar` 只返回空字符串或 `configured`，不暴露本地文件路径；`revision` 为规范化配置的摘要。`GET /chat/api/state` 同时返回 `profile`、`displayName` 和 `profileRevision`，不改变历史游标、消息去重或发送状态逻辑。

头像优先使用 profile 配置的 `brand/avatar.png`（相对 local）或明确指定的本机绝对 PNG 路径，拒绝网络路径与远程 URL，验证真实 PNG、CRC、尺寸和最多 2 MiB。头像未配置时保留旧 `local/avatar/cetvia.png` 与 `user.png` 兼容，随后回退包内默认头像。头像通过既有受鉴权的内容摘要 URL 提供，更新后旧 URL 不再返回新内容。

桌面保存后可向聊天页派发 `cetvia:profile-refresh`；页面立即请求增量状态与头像，更新显示名、错误文案、作者、头像和表情发送提示，同时保留草稿及滚动位置。没有派发事件时，正常状态轮询与一秒头像轮询同样会热更新。

收藏列表向浏览器提供同源地址 `/chat/api/stickers/image?md5=<md5>`，浏览器通过自己的 HttpOnly 聊天会话取图。该路由校验同源、会话及已同步收藏 MD5，再由后端读取 `GET /api/stickers/image?md5=<md5>` 并带 `x-console-token`；令牌不进入 HTML、图片 URL 或响应。代理只接受不超过 1 MiB、MIME 与真实格式一致的 PNG/GIF/WebP/JPEG 图片，保留原始动画字节，不跟随重定向。最多缓存 48 张/16 MiB、60 秒，按当前桥接凭据与会话隔离。加载失败由图片占位回退，界面不再直接请求 p.qpic.cn；CSP 的 img-src 仅允许 self。本地导入缩略图和原有单次发送、imageAccepted 回执规则继续使用。
