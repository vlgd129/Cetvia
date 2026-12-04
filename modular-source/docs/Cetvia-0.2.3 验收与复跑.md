# Cetvia 0.2.3 验收与复跑

Windows 10/11 x64 完整包。应用和依赖随包，数据保存在包内 `local/`。使用既有桥接时仍调用原接口，不复制人格或主记忆。首次独立启动保留空白实例提示。

## 表情收藏

聊天输入框左侧点笑脸，打开网格收藏栏。支持全部、桥接收藏、本地、最近四个分类，按备注搜索、分批显示、刷新及本地导入。桥接收藏来自 `GET /api/stickers?limit=...&count=...`，后台带 `x-console-token`。缩略图直接加载 `https://p.qpic.cn`；失败显示占位。加载旧缓存不会清空收藏，刷新失败会提示已过期。

本地导入 PNG/GIF/WebP，最多 1 MiB，可填备注。原文件内容保留，动画不转换为静态。素材索引在 `local/stickers/index.json`；最近 24 张与发送回执在同目录的专用本机数据库。备注和图片只在选择发送时交给你连接的 DSH。

**点一张就是你发给 DSH 的聊天消息**。现有桥接模式使用 `POST /api/console/notify-ai`，头 `x-console-token`，体含当前 `key`、`message`、`imagePath`、`replyTo:console`。图片下载、校验后放入本实例 `local/stickers/outbox/`。只有 HTTP 200、`ok:true`、会话 key 相符且 `imageAccepted:true` 才显示“已交给小鲸”。这表示桥接接受图片进入 DSH，不表示模型一定能理解图片、已经回复或对方已读。原生 DSH 没有返回请求编号时，界面显示客户端回执编号。

独立空白实例使用同一 DSH 会话的原生 image content 入队，不经过 QQ 发图。聊天里显示用户表情与接收状态。文本回复继续按原有会话记录同步。发送意图在发送前落盘；重复请求和未知结果不自动重发，未知时点“核对回执”只查原请求。切换会话后，最近使用、历史及回执相互隔离。

## 三步验证

1. 核对 ZIP 的 SHA-256 与同名 `.sha256`，完整解压到一个新的 D 盘目录。运行：

   ```powershell
   .\Verify.cmd
   & .\runtime\node.exe .\scripts\test-cetvia-023.mjs --simulate
   ```

   预期均退出 0；Verify 输出 `status:verified`、`productVersion:0.2.3`。模拟测试 14 项通过、0 失败，只调用测试服务，不发真实 QQ、不访问你的 DSH。

2. 双击 Cetvia.exe，打开聊天表情栏，检查分类、备注搜索、加载失败占位、空库引导和本地导入。图片入站需要使用支持 `imageAccepted` 的桥接版本；旧入口不能仅凭 HTTP 200 当作已收图。

3. 如需真实验收，在自己已配置 `existing-bridge` 的安装目录运行下面**一条命令**。它先列出 48 张，再仅选择其中一张发给当前 DSH；不会调用 QQ 发送接口。

   ```powershell
   & .\runtime\node.exe .\scripts\test-cetvia-023.mjs --send --index 0 --receipt-file "$PWD\local\sticker-acceptance.jsonl"
   ```

   预期先输出 `returned:48`，再输出 `status:confirmed`、`serverConfirmed:true`、`delivery:bridge-accepted` 和回执编号。小于 48 张的库按实际数量输出。收据必须是全新文件；同收据再次运行会拒绝发送。未知结果保留原收据，不换文件重试。只列表时去掉 `--send --index ... --receipt-file ...`。

## SnowLuma 登录管理

本版支持两种源：有效的程序目录 `snowluma/` 优先，或设置中的 `snowlumaDir` 外部路径。原厂文件不含在本包；未提供书面再分发授权时，使用页面上的官方下载安装引导。见 `snowluma/README.md` 和 NOTICE。

在 **QQ 连接 → 内置桥接 → SnowLuma 登录管理** 保存目录、QQ.exe 和 WebUI 密码。点一键连接后依次等待 5099、检查 QQ 是否已运行、必要时拉起一次、WebUI 登录与注入，再核对 3000/3001。已有 QQ 不重复拉起；多目标不明确时要求你在原进程注入页选择。状态显示真实进程数量与端口。失败有对应提示并冷却 10 分钟。

首次协议、二次验证、改密码与 QQ 扫码需要在 SnowLuma/QQ 原界面完成。HTTP 与 WS 访问令牌应在原 WebUI 中设为一致，再填写 Cetvia。停止仅处理 Cetvia 本次启动并追踪的 SnowLuma/QQ；外部已有服务保留。existing-bridge 模式继续只读原 3100 的状态，不操作原 QQ 或注入。

这台机器的生产 5099/QQ 已在使用，本轮只对新管理流程做隔离模拟测试，不重复启动或注入它。内置源的真机“5099 启动、注入成功、状态真值”三步验收应在本人准备的隔离新实例完成；不能把模拟截图当成真实注入证明。

## 升级与退出

从托盘正常退出旧版，备份自己的 local。将新版解压到空目录，完成 Verify 后迁入自己的 local。不要覆盖运行中的程序。关窗留在托盘，托盘右键退出停止本实例拥有的服务。完整启动测试仍需无 local 的新副本及空闲 3334/3335：

```powershell
& .\runtime\node.exe .\test-cetvia-desktop.mjs
```

预期 `status:passed`、`appAsarLoaded:true`、`closeToTray:true`、`portsReleased:true`、`remainingPackageProcesses:0`。首启最多观察 3 分钟。首启遇到 SmartScreen，核对 ZIP 摘要后点 **更多信息 → 仍要运行**；自签 CN=Cetvia Test Publisher 不会消除系统提示。设备策略不允许继续时按设备策略处理。

## 常见提示

| 提示 | 下一步 |
| --- | --- |
| 3100 未监听 | 先启动你配置的桥接，再刷新。 |
| 401 / 入口失效 | 核对本机桥接令牌或 SnowLuma WebUI 密码。 |
| 401 dsh web | 重新从 Cetvia 获取带令牌的登录入口。 |
| 图片未确认 | 保留原回执；旧桥接可能忽略附件，不要连点重发。 |
| 图片太大 | 表情限制 1 MiB；普通图文通道最大 10 MiB。 |
| QQ 需扫码 | 在 QQ 本身完成登录，再刷新。 |
| 文件已损坏 | 若来自 QQ 注入，检查 SnowLuma/NapCat 与 QQ 版本是否匹配；若 Verify 摘要不符，重新解压可信完整包。 |

实际包 SHA、测试结果和截图由同目录的发布记录提供。这里的“预期”是复跑判据，不代表所有设备的真机验收已经执行。
