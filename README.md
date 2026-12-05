# Cetvia

Cetvia 是面向 Windows 的 AI 伙伴应用。聊天时点一下 ☆，就能把想留住的那句话存成星辰。下次打开记忆星图，点开它，读到当时的原话，再从那里接着聊。

**Windows x64 · 0.2.24 公测版**　[Windows 版本与下载](https://github.com/vlgd129/Cetvia/releases) · [观看 20 秒演示](docs/media/first-star.mp4)

[![Cetvia 首次体验中的示例星图，点击观看演示](docs/media/first-star.png)](docs/media/first-star.mp4)
Cetvia 支持 DSH，也支持直接连接模型 API。
- 已经在 DSH 里养了自己的 AI 伙伴，用「DSH 通道」配对，选择并授权已有会话，就能在 Cetvia 里接着聊。
- 只有模型 API，首次打开时选「连接自己的模型」，填入服务地址、模型名，以及服务要求的密钥。只要服务支持 OpenAI 兼容的 Chat Completions 接口，就可以直接聊天、保存本机聊天记录、把消息收藏成星辰，无需另外安装 DSH。
- 只是想先试试，选「体验示例星图」，离线就能走完从对话收藏到查看原文的流程。

    
20:58

## 第一次打开

1. 运行 `Cetvia-0.2.24-Setup.exe`，打开 Cetvia，选择「体验示例星图」。这个体验可以离线使用，退出后示例对话自动清空。
2. 要开始自己的对话，选择「连接自己的模型」，填写兼容服务的地址和模型名。需要密钥的服务再填写 API Key。已有 DSH 或本机桥接的用户可以从高级设置接入。
3. 点消息旁的 ☆，可以改标题，也可以附上上一问。保存框会告诉你这颗星存在哪里。在「记忆 → 星图 → 最近收藏」可以按时间找回它。

独立模型聊天默认是临时对话。在聊天页打开「聊天记录」并启用本机保存后，重新打开应用可以继续最近的对话。你可以随时清空记录。选择外部模型服务时，发送的对话会提交给你配置的服务。

如果遇到问题，可以在反馈中附上「关于 Cetvia」里的版本、使用的连接方式，以及卡在哪一步。截图前请遮住私人聊天内容和密钥。[首次使用反馈](https://github.com/vlgd129/Cetvia/issues/new?template=first-run.yml)

## 可选的 QQ 接入与项目归属

在「功能 → QQ 接入」开启工具后，可以进入「QQ 连接」「SnowLuma 管理」和「账号与白名单」，伙伴可调用已授权的 QQ 工具。关闭后，Cetvia 会收起这些入口和工具，保留账号设置。新安装默认关闭，升级时沿用旧配置中明确启用的 QQ 功能。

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

桌面聊天可独立连接 DSH。使用者在设置页选择并授权会话，断线后可在「管理 → 维护 → DSH通道」中打开 DSH、自检和重连。配对私钥、令牌、聊天、日记、记忆数据库、壁纸和个人配置保存在本机。

项目许可见 [LICENSE](LICENSE)。第三方代码与素材沿用各自许可，见 [组件声明](modular-source/NOTICE.md) 及各组件目录中的声明。
