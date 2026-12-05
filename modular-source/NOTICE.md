# Cetvia 第三方组件声明

## Cetvia 桥接与 QQ 协议端

`cetviabridge/cetviabridge.mjs` 来自 Cetvia 项目，通过 OneBot v11 与用户自行安装和运行的 QQ 协议端通信。桥接的运行配置保存在安装目录的 `local/cetviabridge/config.json`。组件来源和连接方式见 `docs/安装与升级.md`。

「QQ 接入」的开关、管理界面和桥接适配由 Cetvia 维护。Cetvia 贡献者编写的代码按 MIT 许可发布。能力目录另保留 Derpyu520 和 qq-bridge / QSH 贡献者的 MIT 版权声明。[Cetvia 许可](LICENSE) · [能力目录许可](cetviabridge/abilities/LICENSE)

**SnowLuma 是 SnowLumaDevs 独立开发的闭源软件，版权归 SnowLumaDevs。** 该软件适用其权利人为所用版本提供的最终用户许可协议（EULA）。用户自行取得并安装原厂程序，再在 Cetvia 中指定本机目录。本项目对 SnowLuma 的集成用于非商业用途。随第三方安装包分发或自动部署其专有组件，需要权利人事先书面授权。[SnowLuma 作者主页](https://github.com/SnowLuma) · [本机接入说明](docs/SnowLuma自行安装.md)

QQ 产品及相关标识归腾讯。Cetvia 独立维护这项第三方接入，使用 QQ、SnowLuma 等名称仅用于标明兼容的产品。

## 随包第三方组件

- Node.js 运行时的项目及第三方声明见 `runtime/LICENSE.txt`。
- `ws` 的 MIT 许可见 `framework/node_modules/ws/LICENSE`。
- 本机记忆七层表结构源自 meow-memory 0.32.1。原 MIT 许可见 `cetviabridge/MEOW-MEMORY-LICENSE.txt`。
- DSH 与其依赖的许可声明随各运行时组件保留。
- Electron、Chromium 与其第三方组件的许可见桌面程序目录中的 `LICENSE.electron.txt` 和 `LICENSES.chromium.html`。
- QuickJS 和 QuickJS Emscripten 的 MIT 许可见 `resources/tools/vendor/LICENSE`。
- 记忆星图背景改编自 ESO/S. Brunier 实拍的 [The Milky Way panorama](https://www.eso.org/public/images/eso0932a/)，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。为适配界面，背景做了旋转、裁切、调色和尺寸调整。

Cetvia 自有代码按根目录 `LICENSE` 发布。`MEOW-MEMORY-LICENSE.txt` 只覆盖随包的 meow-memory 结构与相关代码；其 MIT 许可不改变用户自行接入的模型、QQ 协议端或 SnowLuma 的许可义务。
