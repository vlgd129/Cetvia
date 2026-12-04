# 配对与桥接服务

这里保存了 Cetvia 的本机 DSH 配对插件、签名传输客户端和两个 stdio MCP 服务。

## DSH 配对

使用 PowerShell 7 执行 `./Install-Pairing.ps1 -Action Install` 安装插件，再从 DSH 的「设置 → Cetvia 本机配对」选择需要授权的会话。桌面版与 DSH 插件须使用同一个本机桥接目录。通过环境变量 `CETVIA_BRIDGE_ROOT` 将 DSH 指向安装目录的 `local/cetviabridge`，配对命令行也使用这个变量。未设置时，独立客户端与插件使用用户目录下的 `.cetvia/bridge`。

使用 `node Pair-Cetvia.mjs request` 发起配对，通过 `node Pair-Cetvia.mjs status` 查看授权状态。运行 `node --test Test-PairConnection.cjs Test-PairOwner.cjs` 进行隔离测试。

## MCP 服务

进入 `mcp` 并执行 `npm ci`。DSH 可分别以 Node.js 直接启动 `src/mcp-host-server.js` 和 `src/mcp-web-search-safe.js`。网关与搜索参数可放在本目录的 `mcp/config.json` 中。

- `snowluma_status` 查询 OneBot 网关。默认访问本机 3000 端口，可通过配置段 `snowluma.httpUrl` 和 `snowluma.accessToken` 调整。
- `ashu_memory` 调用使用者自己的记忆程序，环境变量 `CETVIA_ASHU_MEMORY_CLI` 指向其绝对路径。该外部记忆程序和个人数据库须自行配置。
- `web_search` 可读取显式设置的 `DEEPSEEK_API_KEY`。其他搜索参数见 `web-search.js` 中的 `loadSearchConfig`。
- `web_fetch` 在公网 URL、DNS、重定向和响应大小约束下读取内容。

桌面自带的桥接入口位于 [modular-source/cetviabridge](../modular-source/cetviabridge)。生产机历史外部桥接实例及其部署数据由各实例自行管理。
