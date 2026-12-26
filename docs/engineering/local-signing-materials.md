# 本机签名材料

Android、iOS、鸿蒙签名材料固定放在项目内的 `local-signing/`。该目录由 Git 忽略，不随源码分发；口令和 AppKey 保存在同样被忽略的 `scripts/local-secrets.env`，不能放进版本库。按团队受控渠道准备每台机器的文件与密钥。旧的 `.local-signing/` 仅作为指向 `local-signing/` 的兼容链接。仓外 `~/workspace/nuwax-signing/` 和 `~/workspace/nuwax-signing-hm/` 不再作为脚本回退路径。

团队可将完整的 `local-signing/` 打成 ZIP，通过内部渠道交给有权限的打包人员；同事将目录解压到项目根目录后，正常使用 HBuilderX 的运行和发行菜单即可。鸿蒙默认识别 `harmony-app/` 中约定名称的文件和 `material/` 加密材料，不需要另建环境配置；非默认的 HBuilderX 或 DevEco 安装路径仍可在本机配置中覆盖。调试描述文件必须覆盖目标真机。

目录结构：

- `android/`：Android 发行签名库及所需本机配置。
- `ios-app/`：开发和发行证书、主 App 与扩展描述文件，以及广播扩展产物。签名时对应身份和私钥仍需存在于 macOS 钥匙串。
- `harmony-app/`：鸿蒙开发、发行证书及描述文件、密钥库和签名所需材料。

项目脚本默认使用已存在的 `local-signing/`。显式设置 `NUWAX_SIGNING_HOME` 可覆盖默认目录；`scripts/local-secrets.env` 中的 Android、iOS、鸿蒙路径应引用 `${NUWAX_SIGNING_HOME}`。iOS 云打包会从签名目录自动将录音和会议广播的扩展描述文件暂存到 `nativeResources/ios/`；会议广播扩展按发行或调试模式选取对应产物，将打包副本版本对齐当前 manifest 后用原证书重签。这些临时文件同样被 Git 忽略。

HBuilderX 的 Android/iOS 云打包窗口有独立保存的证书选择，可能仍显示旧绝对路径；需在窗口中选择项目内的对应文件。鸿蒙项目使用本机配置生成签名参数。文件被 Git 忽略不代表其他打包机能自动获得它们，也不代表无需证书口令或开发者账号权限。

离线 H5 临时工程排除 `local-signing/`、`.local-signing/` 和 `scripts/local-secrets.env`；不要将私钥、密码或整个签名目录放入 `static/`、`nativeResources/` 等会进入 App 包的资源目录。
