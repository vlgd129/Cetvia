# Cetvia 0.2.4 的 QQ 连接与桥接组件

Cetvia 与独立的 QQ 协议端通过 OneBot v11 连接。请先启动你已安装的协议端，在它自己的界面完成账号登录并启用 OneBot。已有桥接地址和访问令牌的用户，可以从 Cetvia 的 **连接本机桥接** 入口继续使用原来的服务。直接在 Cetvia 里聊天仍可使用独立 DSH。

内置桥接入口是 `cetviabridge/cetviabridge.mjs`，由随包 Node.js 运行。Cetvia 把生成的运行配置保存到 `local/cetviabridge/config.json`。

## 新实例连接

### 使用 SnowLuma

本版支持本机 `snowluma/` 组件目录；包含 `index.mjs`、`node.exe` 与原始 `package.json` 的有效目录优先使用。没有内置目录时，在 **QQ 连接 → SnowLuma 登录管理** 填写外部 `snowlumaDir`。原厂发行包需自行安装，本次交付不包含其文件。

在页面填写 `QQ.exe` 路径和 SnowLuma WebUI 密码，保存后点 **一键连接 SnowLuma 与 QQ**。Cetvia 等待 5099，发现已有 QQ 就复用；没有 QQ 时只拉起一次，再通过原 WebUI 注入，核对 3000/3001。QQ 未登录时，前往 QQ 完成扫码。SnowLuma 首次协议、修改密码和二次验证在原 WebUI 完成。

选择转发协议端为 SnowLuma 后，**启动内置桥接** 会先连接 SnowLuma/QQ，再启动 cetviabridge。HTTP 3000 与 WebSocket 3001 的访问令牌需要在原 WebUI 中设为相同，再填入 Cetvia。运行数据与 Cetvia 保存的 WebUI 密码位于本包 `local/`，不要公开该目录。

**停止** 仅作用于本次由 Cetvia 拉起并追踪的进程；外部已运行的服务不归它停止。连接失败进入 10 分钟冷却。正在使用 existing-bridge 时，登录管理不会操作现有 QQ 或注入。

### 使用其他 OneBot 协议端

1. 在协议端手动登录测试 QQ，打开本机 OneBot HTTP `3000` 和正向 WebSocket `3001`。
2. 在 Cetvia **聊天** 页完成随包 DSH 登录。
3. 打开 **QQ 连接 → 内置桥接**，先核对桥接端口。默认 `3100`，已有服务占用时另选空闲端口。
4. 在 **账号、DSH 和私聊转发** 填入主人 QQ、独立的机器人 QQ、本包 DSH 地址和协议端令牌。
5. 如需让机器人回复，开启白名单私聊转发和发送总闸，并填写允许的 QQ 号。需要按白名单查询或手动发送时，启用 QQ 工具。保存后启动内置桥接。
6. 刷新状态并展开 **连接详情**，查看 QQ、桥接、DSH 与私聊转发是否就绪。
7. 要退出，从 **QQ 连接** 停止 Cetvia 启动的桥接。

请为同一个机器人 QQ 保留一个转发实例。只转发主人和白名单的私聊纯文字。断线后不会自动补发旧消息。要使用已有生产桥接，保持 **外部桥接** 并沿用原配置。

运行中可以访问本机 `http://127.0.0.1:3100/health`，若修改了端口则用新端口。HTTP 200 表示桥接进程可响应，`messagingAvailable` 为 `true` 表示转发已就绪，`toolsReady` 为 `true` 表示 QQ 工具已连接通过账号验证的协议端。收到 401 时检查协议端或外部桥接令牌。QQ 需要扫码时在 QQ 或协议端完成登录。如果协议端报告 QQ 文件已损坏，核对 QQ 与协议端版本是否匹配。

## 工具与素材

- QQ 工具开关控制内置桥接的 QQ 工具。发送总闸控制出站操作，关闭后仍可执行已获准的查询。群聊动作按群白名单执行，管理动作还需要该群获得管理授权，且机器人具备所需权限。
- 图片导入支持 PNG、JPEG、GIF、WebP，单张图片最多 10 MiB，收藏表情单张最多 1 MiB。素材保存在包内 `local/media/images` 和 `local/stickers`。从 QQ 收藏表情时，使用 OneBot 在已验证消息中内联返回的图片。协议端可能有更低的文件或消息上限。
- 连接中断时可开启自动重连。发送回执未知时，原请求保留在台账中。重复提交相同请求编号会查询既有记录。

## 发版内容与许可

- 随包的 Cetvia 桥接运行时使用 Cetvia 项目中的实现，通过 OneBot 接口与外部协议端通信。随包依赖的许可和署名按各组件原始条款保留。
- SnowLuma 由用户单独管理。它的原生组件受 SnowLuma 二进制 EULA 第 5.4 条约束。并入第三方安装包或自动化部署需要著作权人的事先书面授权。 [SnowLuma EULA](https://raw.githubusercontent.com/SnowLuma/SnowLuma/v2.2.1/EULA.md)
- 用户提供的 `cetviabridge` 整目录是运行副本，含配置、状态、备份、人格、记忆、日志，以及与锁文件版本不一致的已安装依赖。其 WebSocket 适配器引用了许可文件缺失的 `@snowluma/sdk`。交付包使用现有仓库中的独立桥接代码和经过锁定的依赖。来源副本保留在原位置。
