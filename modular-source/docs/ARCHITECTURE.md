# Cetvia 桌面架构

> 目标：小鲸（QQ 机器人）的桌面控制台前端。后端不变——只读复用 qq-bridge 的 HTTP API（`http://127.0.0.1:3100`）。

## 分层

```
┌────────────────────────────────────────────────────────────┐
│ pages/（12 页：状态 + 登录 + 10 个占位页）                    │
│   页面只读 store、调 store action，不直接 fetch             │
├────────────────────────────────────────────────────────────┤
│ stores/（Pinia）                                            │
│   auth    token 读写 + 登录验证（/api/panel/conn）          │
│   status  状态页数据：5 端点并行拉取 + 单点降级              │
├────────────────────────────────────────────────────────────┤
│ api/（唯一与后端对话的层）                                   │
│   endpoints.ts  15 个面板接口的 TS 签名（S1 为宽松类型）     │
│   client.ts     ApiClient：baseUrl / ?token= / 20s 超时 /    │
│                 错误归一（统一 throw Error）                 │
├────────────────────────────────────────────────────────────┤
│ 桥接 HTTP API（qq-bridge，http://127.0.0.1:3100）           │
│   只读使用，不改后端、不重启服务                             │
└────────────────────────────────────────────────────────────┘
```

## 鉴权流

1. **启动**：`ApiClient` 构造时读 token——URL 查询串 `?token=` 优先，其次 localStorage `whalePanelToken`（与旧版一致）。
2. **路由守卫**：未登录时除 `/login` 外全部重定向 `/login?redirect=原路径`。
3. **登录**：`auth.login(token)` 先临时替换 `client.token`，调 `GET /api/panel/conn` 验证：
   - 成功 → 写入 localStorage、置登录态、跳回 redirect；
   - 失败 → 回滚旧 token、抛错（登录页显示红色错误行）。
4. **每次请求**：`ApiClient.request()` 自动拼 `?token=`（token 为空时不带 token 参数），20 秒超时。
5. **退出**：`auth.logout()` 清 localStorage 与内存 token，回登录页。

## 错误与降级

- **错误归一**：HTTP 非 2xx 或后端 `{ok:false,error}` → `throw Error(error)`；超时 → `Error('请求超时')`。
- **状态页**：5 端点（conn / context / activity / snowluma / starmap/view）用 `Promise.allSettled` 并行拉取，单点失败只把该块置 null 并记入 `errors`，页面显示降级提示条，不整页崩。
- **顶栏心跳**：轻量 `panelConn`，30 秒一次，失败只变灰点（在线 → 离线）。
- **降级入口**：旧网页版 `/panel`（`qq-bridge/src/panel-page.js`）保留，桌面壳不可用时仍可用。

## 工程约定

- 路由 **hash 模式** + `base: './'`——Electron 以 `file://` 打开时可用。
- UI 自建设计系统：`src/design/tokens.css`（米色纸质风 CSS 变量，取色自旧面板）。
- 测试：vitest，`tests/**/*.spec.ts`，S1 只做 ApiClient 冒烟。
- 命令一律 `D:\工具\nodejs\npm.cmd`（npm.ps1 被执行策略禁用）。
- 代码与日志严禁出现真实 token。

## 里程碑

- **S1**（本次）：工程骨架 + 设计系统 + 登录 + API 层 + 状态页。`build`/`test`/`dev` 全通过。
- **S2**：12 页迁移（3 批），按接口清单逐页收紧 TS 类型；剩余 10 页替换占位页。
- **S3**：Electron 主进程 + electron-builder 打包 exe + 图标。
- **S4**：上线验收 + 降级保留。
