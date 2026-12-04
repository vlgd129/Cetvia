# Cetvia 第三方组件声明

## Cetvia 桥接与 QQ 协议端

`cetviabridge/cetviabridge.mjs` 来自 Cetvia 项目，通过 OneBot v11 与用户自行安装和运行的 QQ 协议端通信。桥接的运行配置保存在安装目录的 `local/cetviabridge/config.json`。组件来源和连接方式见 `docs/安装与升级.md`。

SnowLuma 由 SnowLumaDevs 开发，适用其源码许可及发行版 EULA。Cetvia 发行包独立于 SnowLuma 的发行包。 [SnowLuma EULA](https://raw.githubusercontent.com/SnowLuma/SnowLuma/v2.2.1/EULA.md)

SnowLuma 版权归 SnowLumaDevs。本项目的这项集成用于非商业用途。把 SnowLuma 随 Cetvia 分发或作为第三方包自动部署，需要权利人的事先书面授权。当前交付没有此项书面授权，因此不包含 SnowLuma 原厂文件；界面提供官方发布页和自行安装引导。用户可在本机自行安装到 `snowluma/`，或填写 `snowlumaDir` 外部目录。该本机接入能力不代表取得再分发授权。

## 随包第三方组件

- Node.js 运行时的项目及第三方声明见 `runtime/LICENSE.txt`。
- `ws` 的 MIT 许可见 `framework/node_modules/ws/LICENSE`。
- 本机记忆七层表结构源自 meow-memory 0.32.1。原 MIT 许可见 `cetviabridge/MEOW-MEMORY-LICENSE.txt`。
- DSH 与其依赖的许可声明随各运行时组件保留。
- Electron、Chromium 与其第三方组件的许可见桌面程序目录中的 `LICENSE.electron.txt` 和 `LICENSES.chromium.html`。
- QuickJS 和 QuickJS Emscripten 的 MIT 许可见 `resources/tools/vendor/LICENSE`。
- 记忆星图背景改编自 ESO/S. Brunier 实拍的 [The Milky Way panorama](https://www.eso.org/public/images/eso0932a/)，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。为适配界面，背景做了旋转、裁切、调色和尺寸调整。

Cetvia 自有代码按根目录 `LICENSE` 发布。`MEOW-MEMORY-LICENSE.txt` 只覆盖随包的 meow-memory 结构与相关代码；其 MIT 许可不改变用户自行接入的模型、QQ 协议端或 SnowLuma 的许可义务。
