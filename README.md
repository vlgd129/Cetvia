# Cetvia

Cetvia 是面向 Windows 的桌面伙伴应用。它把小鲸的对话、QQ 连接、可安装能力、记忆星图和个性化外观放在同一界面。当前桌面源码基线为 **0.2.23**，包含小鲸通道自检、主动连接和 DSH 本机配对。

## 可选的 QQ 接入与项目归属

在「功能 → QQ 接入」开启工具后，可以进入「QQ 连接」「SnowLuma 管理」和「账号与白名单」，小鲸可调用已授权的 QQ 工具。关闭后，Cetvia 会收起这些入口和工具，保留账号设置。新安装默认关闭，升级时沿用旧配置中明确启用的 QQ 功能。

Cetvia 维护并开源接入开关、管理界面和 OneBot 桥接适配。**SnowLuma 是 SnowLumaDevs 独立开发的闭源软件。** 使用者自行取得并安装原厂程序，遵守所用版本的最终用户许可协议（EULA）。QQ 产品及相关标识归腾讯，本项目使用这些名称仅用于说明兼容性。[第三方组件声明](modular-source/NOTICE.md) · [SnowLuma 作者主页](https://github.com/SnowLuma)

## 源码目录

- [modular-source](modular-source) 包含 Vue 桌面界面、Electron 主进程、内置能力、星图和桌面测试。
- [whale-framework](whale-framework) 包含聊天服务、网关和便携版运行框架。
- [bridge-migration](bridge-migration) 包含 DSH 配对和桥接迁移相关源码。

## 开发桌面界面

在 Windows 上安装 Node.js 24 和 npm，然后从仓库根目录执行：

```powershell
cd modular-source
npm ci
npm ci --prefix tools
npm ci --prefix cetviabridge/abilities
npm run test:ui
npm run build
```

`npm run dev` 打开 Vite 开发服务。需要主进程 IPC 的功能在 Electron 中验证，已启动 Vite 后可在同一目录另开终端执行 `npm run app:dev`。桌面发行构建还会使用单独准备的运行时和 Windows 签名材料，详见 [桌面工程说明](modular-source/README.md)。

## 本机数据

桌面聊天可独立连接 DSH。使用者在设置页选择并授权会话，断线后可在「管理 → 维护 → 小鲸通道」中自检和重连。配对私钥、令牌、聊天、日记、记忆数据库、壁纸和个人配置保存在本机。

项目许可见 [LICENSE](LICENSE)。第三方代码与素材沿用各自许可，见 [组件声明](modular-source/NOTICE.md) 及各组件目录中的声明。
