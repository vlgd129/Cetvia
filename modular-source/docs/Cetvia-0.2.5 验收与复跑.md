# Cetvia 0.2.5 验收与复跑

此版优化反复切页的等待与聊天重载：页面通过 KeepAlive 常驻内存，保留数据、滚动位置和未提交草稿；60 秒内数据未标脏时切回不新增读取。手动刷新、保存后的脏标记和过期重验证仍可更新数据。

聊天切走只隐藏原生聊天视图，切回挂回原页面。聊天历史、输入框和滚动不重建，后续按增量游标读取新记录。60 秒内不额外认证；会话过期时原地恢复认证，不重载聊天页面。聊天服务异常和渲染进程异常保留恢复路径。

## 已测数据

| 场景 | 测量 |
| --- | --- |
| 隔离 Chromium：4 页各 10 次往返，共 80 次切页 | 首次 HTTP 14 → 最终 14，新增 0 |
| 隔离 Chromium：滚动与草稿 | 40/40 次均保持 137px 滚动和原草稿，100% |
| 隔离 Chromium：切页时间 | 平均 8.56ms，最大 14.10ms |
| 隔离 Chromium：聊天 10 次切回复用 | HTTP 2 → 2（含首次 401 与解锁后 200）；草稿、137px 滚动和原消息节点 10/10 保留 |
| 隔离 Chromium：聊天新增消息 | 原游标后只返回 1 条新记录，已有消息节点继续复用 |
| 原生聊天视图单元测试：10 次重挂 | 页面加载 1 → 1，初始认证 1 → 1；模拟滚动、草稿、游标 10/10 保留 |
| 完整包内复跑：80 次切页 | HTTP 14 → 14，滚动 40/40；平均 11.41ms，最大 21.10ms |
| 完整包内复跑：聊天 10 次切回 | 请求 2 → 2；滚动、草稿、旧节点 10/10；后续只增量返回 1 条 |

上面的 Chromium 统计来自隔离页面和模拟接口，不连接真实 QQ/DSH。原生聊天数据来自 WebContentsView 单元测试，不能代替安装后真人检查。生产 `qq-bridge`、DSH、SnowLuma、QQ 账号和 `D:\Cetvia` 未因这些验收而改动。

本机星图切回继续保留原 DOM。看屏幕页面切走后，晚到的麦克风流会停止，屏幕采集的兜底路径不会误启动。隔离证据附在 `verification-evidence/navigation.json` 与 `verification-evidence/chat-resume.json`；只含合成验收结果，不含 Chrome 用户配置目录。

包内复跑使用随包 Node 与随包网页资产，通过下面说明的临时 Chrome 兼容选项完成；结果附在 `verification-evidence/installed-navigation.json` 与 `verification-evidence/installed-chat-resume.json`。

构建前的最终检查：界面 Vitest 88/88、Electron Node 测试 74/74 通过。该版附带的 `test-cetvia-025.mjs --simulate` 覆盖原生聊天 8 项和便携聊天 49 项，共 57 项。交付 ZIP 旁的两张图为 `Cetvia-0.2.5-切页保留.png` 与 `Cetvia-0.2.5-聊天增量.png`。

## 三步复跑

1. 核对交付的 ZIP SHA-256 与旁边同名 `.sha256` 文件。将包解压到新的 D 盘目录。
2. 在解压目录运行 `Verify.cmd`，预期 `status=verified`、`productVersion=0.2.5`，文件摘要全部匹配。
3. 在同目录 PowerShell 运行：

```powershell
& .\runtime\node.exe .\scripts\test-cetvia-025.mjs --simulate
```

预期隔离套件全部通过；此命令只用模拟桥接与合成数据，不请求生产 3100，不发送 QQ 消息。测试临时数据放在包内 `local/test-temp`。手动界面验收：打开状态、记忆、日记、信，将列表滚动并输入草稿；60 秒内来回 10 次，应保持内容、位置和草稿；聊天切回不闪白、不重建聊天历史。需要完整冷启动/托盘验收时，先确保 3334/3335 空闲，不要为测试停止其他服务。

如果本机已安装 Chrome，还可复跑隔离浏览器实测（仅启动临时 Chrome 配置和本机随机端口模拟服务）：

```powershell
& .\runtime\node.exe .\scripts\verify-cetvia-navigation.mjs
& .\runtime\node.exe .\scripts\verify-cetvia-chat-resume.mjs
```

浏览器复跑使用 `verification-ui/dist` 中与桌面壳相同的网页构建，输出写入包内 `local/verification`。它不读取真实桥接令牌，也不向真实小鲸发送消息。

本机验证发现：包内 Node 启动外部 Chrome 时，Chrome 的隔离初始化可能以 `0x80000003` 退出，而同一脚本在开发运行时可以通过。遇到 `Chrome startup` 时，仅对上述合成数据验收命令追加 `--no-browser-sandbox` 后复跑。此选项仅作用于临时测试 Chrome；Cetvia 应用仍启用 `sandbox:true`、`contextIsolation:true` 和 ASAR 完整性校验。验收过程只打开自身随机端口的合成页面，请勿在该临时浏览器中打开其他网页。

## 分发与数据

Windows 10/11 x64 免安装。包内是空实例，不含任何人的记忆、人格、令牌、QQ 账号或语音库；用户数据首次运行后只存于包内 `local`。SnowLuma 原厂程序不随包，说明位于 `snowluma/README.md`，用户可以自行放入有权使用的版本。

程序使用 `CN=Cetvia Test Publisher` 自签证书。自签不代表 Windows 受信任发行者，SmartScreen 仍可能提示；核对摘要后可点“更多信息 → 仍要运行”。关于页可查看发布者和证书指纹。升级只替换程序文件，保留自己的 `local`；不要用别人的 `local` 覆盖自己的数据。
