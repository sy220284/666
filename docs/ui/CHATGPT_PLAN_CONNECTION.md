# ChatGPT 套餐连接

2026-12-30，作者要求在新版模型设置中支持 ChatGPT 账号套餐登录。创世工坊为开源、本地运行的桌面应用，采用 OpenAI 的公开客户端注册方式，不自建账户后端或中转服务。

## 操作与边界

从设置中的「使用 ChatGPT 套餐」开始，系统浏览器完成账号及工作区选择和权限确认。程序只请求官方规定的身份与推理权限；用户不同意套餐使用时保留登录状态但不运行推理。每条连接有独立注册及安全存储，账号间不能互用凭据，可以重新授权或退出，退出后才可删除。首次连接显示套餐用量说明，模型从当前账号目录读取并自动更新；已选择的模型不会静默换成其他模型。未取得目录时先保留连接，待作者选择实际模型，不虚构可用性。管理用量跳转官方设置；不显示推测的剩余额度，不自动转为付费 API。测试连接及创作需由作者发起，不在登录时消耗生成用量。

主进程生成并持久保存安装标识，通过 loopback、PKCE、state、nonce 和 JWKS 校验身份。刷新串行、按连接隔离，旋转令牌保存在现有 Electron 安全存储。Renderer 不接收令牌，Core 只获得当前连接的短期访问凭据。套餐连接只能访问正式 Responses API，拒绝改写服务地址、计费方式和密钥替换；现有 API-key 连接保持原样。

根据当前预览规范，使用 HTTP SSE、`store: false`、`stream: true`、完整输入与 instructions，省略不支持的参数（包括 `temperature`、`max_output_tokens`）。结构化任务仍走既有本机严格输出验证，不将指令约定当成服务端 Schema 保证；没有收到完成事件的流不能被标记为成功。作者可使用现有上下文容量设置，但本地请求预算不能伪装成该接口不支持的远端硬输出上限。

## 官方依据

- [开源应用套餐授权](https://developers.openai.com/siwc/token-sharing-open-source)
- [注册和身份校验](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [会话更新与退出](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
- [账号模型和推理接口](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- [错误处理](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)

其他模型继续使用原有通用 API 配置。Google AI Ultra 第三方套餐试点仅限当期官方准入应用；Claude 的 Linked billing 关联 API 组织账单而非个人会员额度；Kimi、千问、GLM 的特定套餐受工具和交互使用范围约束；DeepSeek 公开接口仍要求密钥。因此不将这些服务伪装为可直接使用会员额度的连接。

## 验收

账号授权、拒绝、签名与 nonce、固定地址、旋转刷新、权限缺失、退出、模型目录、流终止、额度错误、IPC 凭据隔离采用本地合成身份和服务响应验证。真实账号授权必须由用户在安装后的官方浏览器页面完成；自动测试不发起付费推理，也不使用作者账号凭据。完整仓库 CI 为最终工程验收依据。
