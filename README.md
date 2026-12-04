# Cetvia

Cetvia 是面向 Windows 的桌面伙伴应用。它把小鲸的对话、QQ 连接、可安装能力、记忆星图和个性化外观放在同一界面。当前桌面源码基线为 **0.2.23**，包含小鲸通道自检、主动连接和 DSH 本机配对。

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

首次使用自己的账号配置 QQ 网关与 DSH。DSH 会话由使用者在设置页选择并授权，断线后可在 Cetvia 的「管理 → 维护 → 小鲸通道」中自检和重连。配对私钥、令牌、聊天、日记、记忆数据库、壁纸和个人配置保存在本机。

项目许可见 [LICENSE](LICENSE)。第三方代码与素材沿用各自许可，见 [组件声明](modular-source/NOTICE.md) 及各组件目录中的声明。
