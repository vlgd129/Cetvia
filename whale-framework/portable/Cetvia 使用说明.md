# Cetvia 0.1.1

Cetvia 为 Windows x64 提供本机聊天。整合包包含聊天界面、独立的 DeepSeek Harness 0.2.2-rc.5、自研桥接和 Node 运行环境。

## 连接已有的 DSH 会话

1. 退出 Cetvia。把 `cetvia-existing-bridge.example.json` 复制到包内 `local\cetvia-config.json`。把 `existingBridge.bridgeConfig` 填为本机桥接 `config.json` 的绝对路径，JSON 中可用正斜杠。
2. 确认 `existingBridge.origin` 是正在运行的本机桥接地址。使用默认地址时为 `http://127.0.0.1:3100`。双击 `Cetvia.exe`，聊天页会显示本机 DSH 的连接状态。
3. 发出消息后，已接收但暂时未在回复日志看到新行时，会提示「已送达，可能不回」。桥接掉线时，界面会提示连接问题，并在桥接恢复后重连。

此模式使用桥接设置的主人私聊会话。Cetvia 从桥接配置取得令牌和主人会话标识，向桥接提交消息，并从当前用户的 `~/.dsh/see-now/chat.jsonl` 读取新增回复。已有 DSH 的地址与登录由桥接管理。Cetvia 不启动包内 DSH，也不启用身份导入。若配置中还留有旧的非空 `identity` 字段，请移除该字段再启动。

回复日志由原桥接共用，记录本身没有请求 ID。与其他控制台同时向同一个会话发送时，无法逐条确认回复归属。

## 独立聊天备选

1. 将 ZIP 解压到 D 盘的一个独立文件夹，双击 `Cetvia.cmd`。如果浏览器未打开，访问 `http://127.0.0.1:3335/chat/`。首次启动需要解包 DSH，可能需要几分钟，完成后页面会自动更新状态。
2. 打开解压目录内的 `local/chat-unlock.txt`，把本次解锁码粘贴到页面。
3. 聊天页顶部点 **DeepSeek 登录**，或双击 `Login-DeepSeek.cmd`。也可以直接访问 `http://127.0.0.1:3335/chat/login`。按页面提示解锁，等 DSH 启动后点 **打开 DeepSeek 登录页**。在官方 DSH 界面完成账号登录，再回到 Cetvia 聊天。
4. 双击 `Stop.cmd` 停止。`Status.cmd` 查看运行状态，`Verify.cmd` 核对包文件并运行模拟自检。

聊天端口是本机 `3335`，DSH 默认使用本机 `3334`。`Status.cmd` 中的 `loginUrl` 是 Cetvia 登录入口。DSH 就绪后，`Status.cmd` 也显示 `dshUrl`，与 `local/dsh-url.txt` 中的地址相同。该文件只授权给当前 Windows 用户，停止 Cetvia 时删除。`dshUrl` 含本次运行的登录凭据，请自行在本机使用。直接访问 DSH 的 `3334` 根地址会要求鉴权。

如 `3334` 被占用，复制 `cetvia-config.example.json` 到 `local/cetvia-config.json` 并修改 `dshPort`。解锁码每次重启都会重新生成。登录状态和会话由 Cetvia 的 DSH 保存在 `local/dsh-home`。聊天启动入口无需 QQ、SnowLuma 或现有控制台桥接服务。

未配置本机桥接的安装可使用独立 DSH 和 DeepSeek 登录。该模式保留自己的空白聊天会话。已选择现有桥接但暂时掉线时，Cetvia 会等待它恢复。

## 复跑本机桥接验收

解压后运行以下命令。验收使用模拟桥接和临时日志，需要本机 3335 端口空闲。

```powershell
& .\runtime\node.exe .\tools\integrated\test-cetvia-existing-bridge.mjs
```

## 包内已有框架工具

`Start.cmd` 是既有框架的模拟或测试网关入口。`Chat.cmd` 是兼容原控制台桥接的旧版聊天入口，相关用法见《便携包使用说明》。本机独立聊天使用 `Cetvia.cmd`。

ZIP 与伴随的 `.sha256` 可一起保存。Windows PowerShell 运行 `Get-FileHash -Algorithm SHA256 <ZIP路径>` 可核对下载文件。DSH 及各组件的版本和许可位于包内 DSH 运行时档案中。
