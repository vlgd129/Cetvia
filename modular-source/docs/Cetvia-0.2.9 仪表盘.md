# Cetvia 0.2.9：用量与余额

从左侧“Cetvia → 仪表盘”进入，无需再安装插件。升级按“安装与升级.md”保留自己的 local 目录；已有桥接设置继续使用。

## 可以查看什么

- 累计 Token、输入与输出、缓存命中率。
- 最近 1 小时、24 小时、7 天、30 天的 Token 趋势。
- 最近 30 次请求的模型、回合、Token、缓存与估算花费。
- 各会话累计用量。
- 当前 DSH 登录账号的充值余额和赠金余额，CNY/USD 分开显示。

用量在仪表盘可见时每 3 秒更新，余额每 60 秒查询一次。切走或窗口隐藏后停止页面轮询；切回直接复用数据。多个并发请求会合并。读取失败保留上次成功数据及其更新时间，显示已过期。未知与查询失败不显示为 0。

“累计估算花费”按桥接价目表计算，不能当作真实扣款；余额直接查询账号钱包，不从预算或累计估算费用倒推。充值余额和赠金单独显示，不跨币种加总。Token 在 DSH 返回 usage 后更新，不按屏幕文字长度猜测流式 Token。

时间段图只统计有可定位时间的请求；历史基线可能只有累计数，因此时间段之和不一定等于累计总数。本机空白实例只读自身 local/cetvia-usage.db 中已有的实测记录；未提供缓存明细和计价时显示未知，首次无记录时显示引导。

## 数据与凭据边界

已有桥接的用量只读调用 /api/tokens/summary、/series、/recent，x-console-token 仅在主进程请求头中使用。仪表盘不具备重置账本、修改账号、充值、发送消息或调用模型的能力。

余额优先使用桥接 /api/tokens/balance。桥接旧版没有这个端点时，先使用显式配置的 DSH 启动令牌交换正常登录 Cookie，再只调 account/getBalance。没有启动令牌的本机桥接，沿 DSH 标准 home（显式 dsh.home、DSH_HOME 或当前用户 .dsh）只读读取 deepseek-account-platform/default 的既有账号登录记录，使用与 DSH 自身相同的官方 GET https://platform.deepseek.com/api/v0/users/get_user_summary，凭据仅发回原 issuer（严格限定 https://platform.deepseek.com），不跟随跳转。

空白实例只访问自己的 local/dsh-home/.credentials.yaml；不会回退为生产账号。只投影钱包币种、十进制余额与状态到界面；不显示或保存凭据，不读人格卡、记忆库或会话内容，不写 DSH 凭据，不铸造 Cookie，不重启生产桥接。发行包不含个人账号、余额截图或访问令牌。

## 故障提示

- “桥接访问令牌已失效”：回连接页重新连接本机桥接。
- “DSH 账号登录已失效”：在原 DSH 完成登录，仪表盘下一次余额查询会恢复。
- “余额暂时查询失败”：检查网络；上次余额将标过期，不当作零余额。
- “尚无实测用量”：当前是空白实例，先登录自身 DSH 并开始聊天，或选择已有桥接。

## 开发复跑

在项目目录运行：

```powershell
node --test tests/cetvia-usage-dashboard.test.cjs tests/cetvia-dsh-balance.test.cjs
node node_modules/vitest/vitest.mjs run tests/dashboard.spec.ts
node scripts/verify-cetvia-dashboard-029.mjs --no-browser-sandbox
node scripts/verify-cetvia-dashboard-live.cjs D:\Cetvia
```

最后一条为显式只读现有实例验收，输出不会包含余额金额或凭据。截图完整验收可加 --live-root=D:\Cetvia，真实截图仅保留本机，不打入发行包。测试浏览器兼容选项只作用于隔离 Chrome，桌面应用安全熔丝保持启用。

依据：余额契约核对自随包 @deepseek-ai/dsh-deepseek-account 的 src/details.ts、src/protocol.ts 和 src/types.ts；没有另配官方 API Key，也没有把 API Key 钱包替代为 DSH 账号。

## 0.2.9 更新

累计 Token 新增环形构成图：输入缓存命中、输入未命中（包含缓存写入）、输出，各项显示百分比与数量；无明细时显示空状态。

已有桥接模式聊天历史改为 GET /api/console/messages?limit=200&key=…，兼容 source.channel 对象映射；只接收属于控制台的消息。普通模式继续使用本机历史。消息请求支持独立超时时间。桥接侧已有的三写与定期导入由原桥接负责，本版不修改生产桥接。
