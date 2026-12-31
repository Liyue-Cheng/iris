# Iris 双平台发布指南

Windows x64 由 Actions 构建。Apple Silicon DMG 由发布人在自己的 Mac 构建、签名和公证。仅发 Windows 时，选择 `windows`，留空 `record`，无需启动这台 Mac。首次使用双平台流程前，先完成一次不公开的演练。

## 一次性设置

1. 安装 Xcode 并完成首次启动。打开原生 arm64 终端，准备 Git、GitHub CLI 和 Node 24。用 fnm 时可运行 `fnm install 24`、`fnm use 24`。检查以下命令。GitHub 账号需要能读 Actions 产物、管理草稿并触发工作流，未登录时用 `gh auth login`。仓库应保护 main、发布标签和工作流的写权限。

```sh
uname -m
node -p 'process.platform + "-" + process.arch + " " + process.version'
xcode-select -p
xcrun --find notarytool
xcrun --find stapler
gh auth status
gh repo view --json nameWithOwner
```

2. 用 Account Holder 账号进入 [Apple Developer](https://developer.apple.com/account/)，在 Membership details 找到 10 位 Team ID。打开「钥匙串访问」，选择「文件 → 新建钥匙串」，建立本地文件钥匙串 `iris-release`，保存好解锁密码。检查「我的证书」是否有本团队有效的 **Developer ID Application** 和可展开的配套私钥。
3. 缺少身份时，用「钥匙串访问 → 证书助理 → 从证书颁发机构请求证书」填写邮箱和常用名称，选择存储到磁盘，生成 [CSR](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/)。到 [Certificates](https://developer.apple.com/account/resources/certificates/list) 点 ＋，选择 [Developer ID Application](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)，上传 CSR，下载 .cer，在生成 CSR 的 Mac 导入。Developer ID Installer 用于 pkg。把证书和配套私钥一起放入专用钥匙串，确认其他常开钥匙串没有可用的同一私钥。迁移前先做加密备份。
4. 解锁专用钥匙串，将下面的路径换成实际路径。找到目标团队对应的 40 位大写十六进制指纹。若无有效身份，先处理证书、私钥或信任链问题。

```sh
KEYCHAIN="$HOME/Library/Keychains/iris-release.keychain-db"
security find-identity -v -p codesigning "$KEYCHAIN"
```

5. 登录 [Apple 账户](https://account.apple.com/)，开启双重认证，在「登录和安全 → App 专用密码」生成一个 [Iris 专用密码](https://support.apple.com/zh-cn/102654)。将邮箱和团队占位符换成本机实际值。**只在 notarytool 的隐藏提示中输入专用密码**。查询成功且历史为空也正常。参考 [Apple 公证工具说明](https://developer.apple.com/documentation/technotes/tn3147-migrating-to-the-latest-notarization-tool)。

```sh
xcrun notarytool store-credentials iris-notary --apple-id "<APPLE_ID>" --team-id "<TEAM_ID>" --keychain "$KEYCHAIN"
xcrun notarytool history --keychain-profile iris-notary --keychain "$KEYCHAIN"
security lock-keychain "$KEYCHAIN"
```

6. 在本机建立 `~/Library/Application Support/IrisRelease/config.json`。下列命令只创建目录并打开文件。将后面的 JSON 填入，替换路径、Team ID 和指纹。路径用绝对路径，不能包含字面量 `~` 或 `$HOME`。

```sh
mkdir -p -m 700 "$HOME/Library/Application Support/IrisRelease"
nano "$HOME/Library/Application Support/IrisRelease/config.json"
```

```json
{
  "keychain": "/Users/<USER>/Library/Keychains/iris-release.keychain-db",
  "team": "<TEAM_ID>",
  "identity": "<40_UPPERCASE_HEX_DIGITS>",
  "profile": "iris-notary"
}
```

此流程无需 .p8 或自建 GitHub Secret。Actions 使用内置令牌。密码、验证码、私钥、.p12、.p8 及编码内容不得进入 Git、GitHub、聊天、命令行参数或日志。日志和截图分享前脱敏。正式签名会公开开发者名称和团队信息。不要把签名机接成公共仓库的 runner。

## 可选：让聚焦只显示安装版 Iris

在本机运行以下命令，然后将 `~/Developer/builds/iris/` 添加到「系统设置 → 聚焦 → 搜索隐私」。只排除这个目录，保留项目源码和「应用程序」的索引。

```sh
mkdir -p "$HOME/Developer/builds/iris"
touch "$HOME/Developer/builds/iris/.iris-local-builds"
```

启用后，本机默认打包、直接运行 electron-builder、正式签名脚本中的中间产物按 `~/Developer/builds/iris/<检出路径摘要>/<版本>/` 隔离。不同克隆分别使用各自的目录，同版本打包前的清理只作用于当前克隆。发布留档和公证状态仍保存在 IrisRelease 配置目录下。GitHub Actions、其他平台和未启用的 Mac 继续使用 `dist/release/<版本>/`。移走标记文件即可恢复默认路径，已有文件保留。手动指定其他输出位置时需自行管理索引。

## 每次发版

1. 审核 dev 到 main 的 PR，包括工作流、签名脚本、依赖及锁文件。合并后给 main 当前提交打稳定标签 `vX.Y.Z`。package.json 和 package-lock.json 的两处版本须一致。双平台三阶段使用相同 main 提交，期间避免移动 main 或标签。在独立、干净的本地仓库检出并审核该提交，核对远端是 `Liyue-Cheng/iris`。
2. Actions → Release → Run workflow 选 main，填标签，选 `windows-macos`，留空 `record`，保持 `publish=false`。等待 Windows、Ubuntu 和打包检查完成。从准备摘要复制命令。下例仅示意，编号要换成真实批次。

```sh
npm run release:mac -- vX.Y.Z --run 123456789 --attempt 1
```

3. 脚本先锁定钥匙串，在独立克隆安装依赖，执行 verify、原生 PTY 和许可证检查。核对终端上的仓库、SHA、版本和证书指纹，输入 `yes` 后按系统提示解锁。不允许临时签名。公证通过后会附票、锁定钥匙串，验证镜像和卷内应用，启动打包冒烟。只做本地演练时在上传提示回答 `N`。本机结果位于配置目录下的 `vX.Y.Z/<run>-<attempt>/`，保留 state.json 和原始送审镜像，不要上传该目录。
4. 核对文件、大小和 SHA-256，输入 `yes` 后创建或绑定同标签空草稿，保留已有说明。只上传 DMG 和 provenance-macos.json，自动触发 main 的复核。若触发失败，核对已上传附件后，可复制本地 Review record 到工作流的 `record` 字段，保持 `publish=false`。复核按 ID 读取草稿和 Windows 包。Linux 只能验证文件一致性，签名、公证结论来自 Mac。
5. 对照本机摘要、Actions 复核摘要和草稿中的附件 ID。用有草稿访问权限的浏览器下载 DMG，用 `shasum -a 256 <下载文件>` 核对最终哈希。在干净 Apple Silicon 环境断网拖入「应用程序」，从 Finder 打开，恢复联网后回归项目、文档、Git、终端、项目命令、Agent 和升级保留设置。不要去除隔离属性或关闭 Gatekeeper。下载准备运行的 `verified-release-<attempt>` 验收 Windows 安装与升级。
6. **只有正式放行才执行此步。** 核对说明和两个平台验收记录后，再次在 main 运行 Release，选相同标签和 `windows-macos`，将**复核**摘要的 `运行ID:attempt` 填入 `record`，勾选 `publish=true`。工作流重新检查来源和文件，补入五个 Windows 文件，回读七个文件后公开原草稿。发布后再次下载对照摘要。演练到第 5 步结束。

## 中断、更新与撤销

- 同一批次按原命令重试。已有提交 ID 时自动查询原提交并核对送审哈希，已附票时复验最终镜像。若提交响应丢失，先用上面的 history 查明状态，禁止盲目重送。可用 `xcrun notarytool info "<ID>" --keychain-profile iris-notary --keychain "$KEYCHAIN"` 查询，换成 `log` 查看拒绝原因。先解锁，结束后手动锁回。状态不明时暂停并人工核实，修复或重新构建须新建批次。
- 上传中断只续传本地状态能证明缺失的同批文件。出现未记录的附件、部分 Windows 上传、重复草稿、标签变动、工作流重试或 14 天产物过期时停止，人工核对并处理原草稿后重新准备和验收。重新运行准备时选择重跑全部任务。不要覆盖文件、复用旧批准或自动退回 Windows。已发布的错误版本用新版本修正。
- 证书到期前申请新 Developer ID Application，更新指纹并演练。换机时从离线加密 .p12 恢复证书和私钥，密码分开保存，重新配置公证和本地 JSON。没有私钥备份时重新申请证书。发现 App 专用密码泄露立即在 Apple 账户撤销，重新生成并更新钥匙串。Apple 主密码重置后也应重配。签名私钥泄露时停止发布，联系 Apple 处理证书并核查受影响版本。
