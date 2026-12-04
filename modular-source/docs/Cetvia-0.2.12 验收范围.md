# Cetvia 0.2.12 验收范围

本版在 0.2.11 的星图、440ms 开场、仪表盘饼图和 HTTP 聊天历史补丁上增加本地个性化配置。

## 验收

1. 首次运行后生成 `local/cetvia-profile.json`，内容只有 `name/subtitle/birthday/avatar` 四个字段，且均为空字符串。
2. 在“个性化”页保存名字、副标题、生日和 ≤2MB PNG 头像。
3. 切换到侧栏、关于、状态、聊天，确认名字、副标题、生日和头像立即同步；生日为空时整行隐藏。
4. 关闭程序后再次启动，配置仍保留；删除一个字段后启动不报错并按默认值显示。
5. 人格卡从 `local/roles/` 第一份 `.md` 读取；发行包不含 `local`、记忆库、角色卡、令牌、聊天记录或语音。
6. 运行 `Verify.cmd`，结果必须包含 `status=verified` 与 `productVersion=0.2.12`。

## 0.2.11 回归基线

| 组件 | SHA-256 |
| --- | --- |
| `cetviabridge/starmap/starmap-cluster-page.js` | `8733272e0d3c79d3f201116a222dcfa5a7a953b3d7fd4dd862c1b7985793b855` |
| `electron/cetvia-splash.cjs` | `bb0e203e63880522213437df77759073eef6bb950e920b29e79e55d1f381a2cb` |
| `electron/splash.html` | `aced85a9b809c2f900895403c03b973cf8ca99fff479d59a9c640e2afd35f04e` |
| `portable/chat/dialogue.mjs` | `b12282807d5cd5c429df51041520266770ecced217e308c0434b3444ed422eda` |

本版不会覆盖已安装的 `D:\Cetvia`，也不会重启生产桥接、QQ 或 DSH。
