# Cetvia 0.2.2 验收与复跑

适用 Windows 10/11 x64。完整包包含 Cetvia 桌面应用、Node.js、独立备用 DSH、cetviabridge、本机记忆和三种星图。SnowLuma 与其他 QQ 协议端由用户单独安装并管理。无需安装开发工具。

本文件给出复跑方法和通过条件。实际发布包 SHA-256、Verify 输出和本次执行结果见 ZIP 同目录的发布记录；下述“预期”不是已执行的声明。

## 三步复跑

1. 在 PowerShell 核对 ZIP 的 SHA-256，与同名 `.zip.sha256` 文件逐字比较。将整个 ZIP 解压到 D 盘一个空目录，保留全部子目录。

   ```powershell
   Get-FileHash -LiteralPath .\Cetvia-0.2.2-windows-x64.zip -Algorithm SHA256
   Get-Content -LiteralPath .\Cetvia-0.2.2-windows-x64.zip.sha256
   ```

2. 进入解压后的 Cetvia 目录，运行完整性检查与图文模拟测试。

   ```powershell
   .\Verify.cmd
   & .\runtime\node.exe .\scripts\test-cetvia-022.mjs --simulate
   ```

   两条命令均预期退出码 0。Verify 末行应含 `"status":"verified"`、`"productVersion":"0.2.2"`，以及 `smoke.status="passed"`。模拟测试应显示 `fail 0`，不得显示 `CETVIA_CLI_FIXTURE_NOT_INSTALLED`。测试只访问自行创建的本机模拟服务，使用合成账号和图片，不连接你的 QQ；临时数据位于本副本的 `local/test-runs`。

3. 双击 `Cetvia.exe`，按以下清单逐项查看。关闭窗口后应用应留在托盘；右键托盘选择 **退出 Cetvia** 才会结束本实例启动的服务。已有外部桥接继续由原服务管理。

## 首次启动与连接

- **空白实例**：启动后应显示空白实例提示，不应出现任何预置的个人对话、角色、记忆或语音。没有现有桥接时使用独立模式，等待备用 DSH 启动后点击 **打开 DeepSeek 登录页**。首次就绪最多观察 3 分钟，再根据页面提示排查。
- **已有本机桥接**：使用包内 `cetvia-existing-bridge.example.json` 配置 `local/cetvia-config.json`，设为 `existing-bridge`。把 `existingBridge.origin` 设为你的桥接地址（默认示例 `http://127.0.0.1:3100`），`bridgeConfig` 设为你自己的桥接配置文件绝对路径。文件示例不含令牌或身份。该模式使用已有桥接，不启动备用 DSH、不要求再次登录 DeepSeek，也不复制原人格和记忆。
- **新建 QQ 连接**：先在本人管理的 QQ 协议端完成登录和 OneBot 设置，再在 **QQ 连接 → 内置桥接** 填写实际账号、白名单、OneBot 与 DSH 参数。默认桥接端口为 3100，已有服务占用时选择其他空闲端口。见 [QQ 连接与桥接组件](QQ-连接和-cetviabridge.md)。
- **记忆与星图**：打开 **本机记忆**，确认初始关闭、七层记录为空。开启后保存一条合成记录，切换星图的平面、星群、星系视图，确认记录可查看；关闭记忆后已有记录留在本机。见 [本机记忆与星图](本机记忆与星图.md)。

## 0.2.2 重点验收

| 项目 | 如何核对 | 通过条件 |
| --- | --- | --- |
| 单处 C 标 | 打开聊天页，比较内层聊天顶栏左侧品牌标与其他图标。 | 只有该标为深海蓝底白字 C，保持原尺寸和圆角方形。窗口、托盘、关于页、侧栏、assistant 默认小鲸头像和用户“我”头像保持原样。六项资源 SHA 比对记录随发布记录提供。 |
| 真实 QQ 状态 | 在 existing-bridge 模式打开 **QQ 连接**。 | 页面对已配置的外部桥接查询 QQ 登录态、3000/3001、WebUI、记忆体检。QQ.exe 进程数与 SnowLuma 进程数分开。星图数量与主记忆体检数量分开。接口未提供的字段明确标示。 |
| 状态故障提示 | 在独立测试配置中使用一个未监听的本机端口或错误令牌。 | 显示连接拒绝、鉴权失败、未登录等相应提示及处理方向。一个端点失败不清空其他端点已确认的信息。不要为此停掉正在使用的桥接。 |
| 图文适配 | 先运行上述模拟测试。需要真实验收时，只用已获授权的账号和接收人，在 QQ 连接页选择图片并核对目标。 | 使用 `imagePath` 发送；显示真实消息 ID 和 `serverConfirmed`。发送结果未知时不自动重发。模拟测试覆盖 GIF 原字节保留、大小限制、鉴权、回读和单次发送。 |
| 关闭与退出 | 关窗口、恢复窗口，再使用托盘退出。 | 关窗保留后台，恢复原窗口；退出停止本实例拥有的进程，释放其占用的端口。 |

已有桥接的状态请求为 `GET /api/panel/snowluma`、`GET /api/panel/conn`、`GET /api/panel/health`，均带 `x-console-token`。不会用内置端口的结果代替外部桥接状态。

## 图文接口与回执口径

发送使用 `POST /api/send/private` 或 `POST /api/send/group`，请求头为 `x-console-token`，请求体为 `{userId|groupId, message?, imagePath?, replyToMessageId?}`。发送结果须包含 `messageId`，再用同一鉴权调用 `GET /api/send/verify?messageId=<id>`，核对服务端记录中的 ID、发送者、图片及文字段。无需 `x-agent-token`。

单张图片最大 10 MiB，客户端先校验并将待发字节暂存到 `local/media-outbox`；GIF/WebP 保留动画原字节。部分桥接要求随图文字，遇到提示时补充说明。不能把聊天气泡出现或 HTTP 200 单独当作成功回执。

`serverConfirmed=true` 表示发送回执与服务端 `get_msg` 记录相符。私聊回读接口未提供接收人时，确认依赖本次发送返回的 `key + messageId` 和回读记录，标记 `proof=scopedBySentReceipt`；它不证明对方已读，也不是独立收件人确认。

超时、断线、缺少 ID 或回读不符时，发送结果可能未知。应用保存发送意图，保留待核对图片，不自动重试。请核对已有回执，不要连续点击发送。下面的命令仅显示真实预检与单次发送的参数说明，不执行发送：

```powershell
& .\runtime\node.exe .\scripts\test-cetvia-022.mjs --help
```

CLI 的 `--check` 只预检；`--send` 才发送，并要求校验图片 SHA-256 和使用全新的 `.jsonl` 收据文件。已有收据文件会阻止再次发送。不要用更换收据文件的方式重试未知结果。

## 可选隔离验收

内置桥接的图文、10 MiB 边界和未知回执去重回放：

```powershell
& .\runtime\node.exe .\scripts\test-cetvia-021.mjs
```

预期退出码 0，输出含 `"status":"passed"`、`"serverConfirmed":true`、`"maxImageServerConfirmed":true`、`"duplicateSendsAfterRetry":0`。脚本在同一 D 盘父目录创建临时副本，使用本机模拟 OneBot，结束后清理。

桌面启动验收须另取一个**全新解压、没有 local 目录**的副本，且 3334/3335 空闲。上面的模拟测试会创建 local，因此不要在同一副本接着执行桌面验收。运行前由你正常退出占用这些端口的实例，脚本不会代你停服务。

```powershell
& .\runtime\node.exe .\test-cetvia-desktop.mjs
```

这个脚本会启动空白副本的备用 DSH，检查登录入口 HTTP 200，但不会登录 DeepSeek 或发送 QQ。预期退出码 0、`status="passed"`、`appAsarLoaded=true`、`closeToTray=true`、`trayQuitCallbackVerified=true`、`portsReleased=true`、`remainingPackageProcesses=0`。它最多等待登录入口 180 秒，120 秒是通过目标。资源管理器双击、托盘右键操作、首次自动解锁、关于页签名和具体设备的 SmartScreen 提示仍需人工查看。

## 数据与升级

新实例的数据保存在本包 `local`：配置、聊天、发送台账、素材和首次创建的空记忆库。发布包包含空白角色模板及创建七层记忆的程序，不包含任何人的 memory.db、人格卡、账号、语音或既有运行目录。已有桥接模式访问的原数据仍由原桥接管理，不会迁入本包。

升级前从托盘退出应用并备份 `local`。将新版解压到空目录，完成 Verify 后再把自己的 `local` 放入新目录；不把新版程序覆盖到正在运行的旧目录。导出本机实例可在退出后复制 `local`；删除本机数据可在备份并退出后删除该目录。这样不会删除外部桥接的数据。

本机记忆与星图不做遥测或自动上传。使用 DeepSeek 问答时，你提交的聊天及启用工具后交给模型的结果会随所选会话处理。

## 常见提示

| 提示 | 处理 |
| --- | --- |
| Windows 已保护你的电脑 | 核对 ZIP SHA-256 后，点 **更多信息 → 仍要运行**。若设备策略没有该按钮，以设备策略为准。 |
| 3100 未监听 / 连接被拒绝 | 检查你配置的桥接地址，先启动对应桥接。不要重复占用同一端口。 |
| 401 / 鉴权失败 | 核对外部桥接的控制台令牌和配置文件位置。不要把令牌贴到日志或公开问题单。 |
| 401 dsh web | 登录入口地址已失效。通过应用重新获取带访问令牌的入口，不直接打开裸端口地址。 |
| QQ 未登录 / 需要扫码 | 到 QQ 或协议端自己的窗口完成登录，再刷新连接状态。 |
| 文件已损坏 | 若提示来自 NapCat/QQ 注入，先检查 NapCat 与 QQ 版本是否匹配；若 Verify 报文件摘要不符，重新解压可信的完整包。 |
| `FRESH_PACKAGE_REQUIRED` | 桌面验收需要另外解压的空白副本，不要删除真实实例的数据来满足测试。 |
| `PORT_3334_OR_3335_IN_USE` | 正常退出占用端口的测试实例后再验，勿强制结束其他人的服务。 |

EXE 使用 `CN=Cetvia Test Publisher` 自签测试证书。自签不会消除 SmartScreen 提示；本包不要求把测试证书安装为系统信任根。在 **关于 Cetvia** 中核对实际签名发布者、验证状态和指纹。
