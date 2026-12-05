# SnowLuma 本机组件

SnowLuma 是 SnowLumaDevs 独立开发的闭源软件，版权归 SnowLumaDevs。Cetvia 提供非商业用途的本机接入。由第三方随包分发或自动部署原厂专有组件，需要权利人事先书面授权。

在 Cetvia 的「功能」页开启「QQ 接入」后，即可进入 QQ 连接和 SnowLuma 登录管理。关闭工具会收起管理入口，已保存的连接设置可在下次开启后继续使用。

请使用 SnowLuma 作者提供的、适配当前 QQ 的发行包，并查阅随包的许可证和 EULA。已有发行包可直接配置本机目录。[SnowLuma 作者主页](https://github.com/SnowLuma)

在本机解压后，可把完整的、适配当前 QQ 的运行文件放在此目录，使本目录直接包含 `index.mjs`、`node.exe`、`package.json`、`native/`、`client/` 等原厂文件。不要导入别人的配置、登录状态、日志、记忆或角色文件。

也可在 Cetvia 的 **QQ 连接 → SnowLuma 登录管理** 填写外部 `snowlumaDir`。有效包内目录优先，其次才是外部目录。单纯复制目录不代表取得再分发权；给别人发包前，请重新核对授权。

保存 QQ.exe 位置与 WebUI 密码后，点 **一键连接 SnowLuma 与 QQ**。程序等待 5099、复用现有 QQ 或拉起一次、通过原 WebUI 注入并核对 3000/3001。首次协议、密码修改、二次验证与扫码由你在原软件完成。遇到版本不匹配、未登录或鉴权错误时，按页面提示处理，失败后冷却 10 分钟。

Cetvia 启动的 SnowLuma 数据存到 `local/snowluma/`，保存的管理设置在 `local/snowluma-settings.json`。停止只处理本次由 Cetvia 拉起并记录的进程；现有外部桥接模式不会操作正在使用的 QQ。
