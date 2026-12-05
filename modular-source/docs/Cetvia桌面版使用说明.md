# Cetvia 桌面版 0.2.4

## 开始使用

1. 把压缩包完整解压到 D 盘的 `Cetvia` 文件夹。程序入口为 `Cetvia.exe`。
2. 要用本机已运行的伙伴实例，按照包内《Cetvia 使用说明》配置 `existing-bridge`。双击 `Cetvia.exe` 会自动解锁聊天，直接使用现有桥接。
3. 没有本机桥接时，可使用独立模式。等包内 DSH 启动后点 **打开 DeepSeek 登录页**。

关闭主窗口会把 Cetvia 收到托盘，服务继续运行。点击托盘图标或再次双击 EXE 可以恢复窗口。需要停止服务时，右键托盘图标选择 **退出 Cetvia**。应用设置保存在解压目录的 `local` 文件夹。

## 聊天外观验收

1. 在刚解压的独立副本里打开 **聊天**。海面横贯聊天区。空白实例提示、输入框和顶栏文字清晰可读，侧栏可以看到底层的海色。
2. 在测试会话中生成多条消息，检查双方文字、时间和磨砂气泡。上下滚动聊天记录时，海平线留在窗口的原位置。

## 聊天头像

退出 Cetvia，在解压目录的 `local/avatar` 中放入你自己的 PNG 图片。Cetvia 头像命名为 `cetvia.png`，用户头像命名为 `user.png`。每个文件最多 512 KiB。重新打开聊天页即可看到头像。图片缺失或格式有误时，Cetvia 使用默认头像，用户使用灰色头像。

## QQ 连接

打开侧栏的 **QQ 连接**。选择 **内置桥接** 后，在本机已安装的 QQ 协议端完成登录并启用 OneBot v11，再点 **启动内置桥接**。状态页显示桥接是否可用，以及当前可确认的 QQ 连接情况。使用原有桥接的用户可选 **外部桥接**，继续使用现有服务。

内置桥接的运行配置保存在 `local/cetviabridge/config.json`。QQ 工具和发送总闸分别控制查询及发送。图片单张最多 10 MiB，收藏表情单张最多 1 MiB。连接设置、素材入口和组件来源见 [QQ 连接与桥接组件](QQ-连接和-cetviabridge.md)。

## 控制台面板

聊天、状态、人格卡、记忆、星图、日记、信、账号与白名单、参数都在 Cetvia 侧栏。点 **连接本机桥接**，填写原来使用的桥接地址和访问令牌。配置了现有聊天桥接时，Cetvia 会预填地址。面板会通过原有桥接接口访问数据。人格和记忆文件没有复制到 Cetvia。

## 首次运行遇到 SmartScreen

1. 确认 ZIP 来自 Cetvia 的交付目录，且 SHA-256 与随包的 `.sha256` 一致。
2. Windows 显示「Windows 已保护你的电脑」时，点 **更多信息**。
3. 核对应用名为 `Cetvia.exe`，再点 **仍要运行**。如果设备策略没有提供这个选项，以设备策略为准。

EXE 附带 `Cetvia Test Publisher` 的自签测试签名。启动后在左侧点 **关于 Cetvia**，可以查看实际 EXE 的签名发布者、Windows 验证状态和证书指纹。自签包仍可能触发 SmartScreen。 [Microsoft SmartScreen 说明](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)

## 复跑本机桥接验收

在解压目录运行：

```powershell
& .\runtime\node.exe .\tools\integrated\test-cetvia-existing-bridge.mjs
```

套件使用本机模拟桥接和临时聊天日志，验证内置 DSH 停止时可以聊天、日志尾随、桥接掉线提示和重连。运行前先退出其他正在使用 3335 的 Cetvia 实例。

## 桌面验收

在刚解压的空白副本执行以下命令，验收独立备用模式的桌面启动和退出。启动前应释放 3334 和 3335 端口。

```powershell
& .\runtime\node.exe .\test-cetvia-desktop.mjs
```

预期退出码 0，JSON 中 `closeToTray`、`runtimePortsPreserved`、`samePrimaryReopened`、`trayQuitCallbackVerified` 和 `portsReleased` 均为 `true`，`remainingPackageProcesses` 为 `0`。登录就绪最多观察 180 秒。完整包校验用同目录的 `Verify.cmd`。另用空白副本实测 SmartScreen 提示、托盘右键菜单、首次自动解锁和关于页。
