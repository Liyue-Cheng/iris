---
title: SessionStart hook 注入的 project root 显示为配置目录
status: Done
---

# SessionStart hook 注入的 project root 显示为配置目录

## 现象

在 Iris 中从聚焦文档 `.iris/default/issue/2026-12-09-业务逻辑与可拓展功能分析.md` 启动 Antigravity CLI（`agy`）终端会话时，SessionStart hook 注入的系统消息出现路径错误：

```text
Iris: This terminal was started by Iris; project root: C:\Users\liyue\.gemini\config; focused document: .iris/default/issue/2026-12-09-业务逻辑与可拓展功能分析.md
...
<iris-focus path=".iris/default/issue/2026-12-09-业务逻辑与可拓展功能分析.md">
The focused document is not currently on disk and may have been moved or deleted. Keep the path as context and follow the user's request; if the task depends on that file, report that it is unavailable.
</iris-focus>
```

实际项目根目录是 `E:\projects\iris`，聚焦文档也确实存在于 `E:\projects\iris\.iris\default\issue\2026-12-09-未命名.md`，但 hook 把 `project root` 识别成了 `agy` 的 hook 配置文件所在目录 `C:\Users\liyue\.gemini\config`，导致拼接路径查找失败、未能内联文档快照。

## 初步定位

- `src/main/terminal-session-manager.ts` 启动 PTY 时只设置了进程 `cwd` 与 `FOCUS_DOC` / `IRIS_WORKSPACE_PATH`，未在环境变量中显式写入项目根目录。
- `src/main/agent-injection.ts` 中的 `FOCUS_CONTEXT_SCRIPT`（第 76 行 `$root = (Get-Location).Path`）和 `POSIX_FOCUS_CONTEXT_SCRIPT`（第 137 行 `root="$PWD"`）假设 CLI 执行 SessionStart hook 时的工作目录就是项目根目录。
- `agy` 的 hook 配置位于 `~/.gemini/config/hooks.json`（见 `src/main/agent-injection.ts` 第 187 行），执行 hook 时的工作目录落在了 `C:\Users\liyue\.gemini\config` 而非当前项目目录（待确认是 `agy` 固定以 `hooks.json` 所在目录为 cwd，还是特定场景下的行为）。

## 候选解决思路

1. **在终端会话环境变量中显式注入项目根目录**（如 `IRIS_PROJECT_ROOT`）：
   - `TerminalSessionManager` 启动会话时写入 `IRIS_PROJECT_ROOT = projectRoot`（并在需要时注意避免子进程继承错误值）；
   - `focus-context.ps1` / `focus-context.sh` 优先读取 `IRIS_PROJECT_ROOT`，缺失时再回退到当前工作目录（`Get-Location` / `$PWD`）。
   - 附带收益：即使其他 CLI 在子目录、hook 配置目录或 `git worktree` 中调用 hook，也能稳定解析到主项目的 `.iris/` 路径。
2. **核查 `agy` hook 协议是否通过 stdin/环境变量传递工作目录**：确认 `agy` 是否透传了终端进程环境变量（本次复现中 `FOCUS_DOC` 已被成功读取，说明终端环境变量确实透传到了 hook 进程）。

## 待确认与后续步骤

- [x] 确认是否采用新增 `IRIS_PROJECT_ROOT` 环境变量并优先于 `cwd` 的方案（2026-12-10 用户确认实施定位可靠性修复）
- [x] 检查已有脚本升级与兼容性（旧版 `focus-context.ps1/.sh`、`agent:injection-state` 的 `stale` 检测、POSIX 脚本与测试；结果见下）
- [ ] 在 `agy` 以及其他已接入 hook 的 CLI（Claude Code、Codex 等）上实测验证修复效果

## 2026-12-10 定位可靠性修复

本轮按用户要求实施项目根目录定位修复；上下文截断、预览与补读规则留待后续处理。

实施计划：

1. 创建终端会话时显式写入 `IRIS_PROJECT_ROOT`，覆盖可能继承的旧项目值，覆盖文档与工作区会话。
2. PowerShell 和 POSIX hook 优先读取该变量，缺失或为空时回退到当前目录，兼容已有会话。
3. 验证普通输出与 agy JSON 包装在不同执行目录下均能读取正确文档，并检查脚本自动升级与无聚焦会话行为。

### 实施结果

- `TerminalSessionManager` 创建文档、工作区和项目命令会话时，统一设置 `IRIS_PROJECT_ROOT = input.projectRoot`，覆盖父进程可能携带的旧项目值。
- PowerShell 和 POSIX hook 优先使用 `IRIS_PROJECT_ROOT`；变量缺失或为空时沿用当前目录，兼容旧会话。只有根目录变量、没有聚焦文档或工作区时仍不输出上下文。
- agy 的 JSON 包装继续调用同一定位逻辑，其他 CLI 的普通输出也使用本次修复。
- 脚本升级沿用现有机制：源码核对确认 `agent:injection-state` 按完整模板内容检测 `stale`，Iris 启动时调用 `ensureFocusScriptCurrent` 自动更新机器级脚本，CLI hook 命令路径无需改变。现有脚本创建、旧版刷新、当前版本不重写测试通过。
- 已同步 `status/开发与构建.md` 中的会话环境说明。本轮未修改上下文完整性提示词或软件协议模板。

### 验证证据

- 先对旧实现运行新增定位用例：PowerShell/POSIX × 普通/agy 共 4 项均失败，输出显示读取了 hook 执行目录下的同名干扰文档，复现了共用脚本的定位缺陷。
- 修改后运行 `npm test -- src/main/agent-injection.test.ts src/main/terminal-session-manager.test.ts`：2 个文件、40 项全部通过。实际执行 Windows PowerShell 与 Git Bash 下的 POSIX 脚本，覆盖与执行目录不同的项目根目录、中文/空格/方括号路径、同名干扰文档、缺失/空根目录变量回退、工作区会话、仅根目录时静默、覆盖继承的旧根目录，以及已有脚本生命周期。
- `npm run typecheck` 通过，包含三个 TypeScript 项目和 `check:async`、`check:action-scope`、`check:layout`。
- 尚未运行真实 agy/Claude Code/Codex 会话验收，也未在原生 macOS/Linux 上执行；Git Bash 的 POSIX 脚本验证不等同于这些平台的完整验收。agy 为何选择配置目录作为 hook cwd 的内部原因，本轮未进一步确认。

### 生效方式与待验收项

需启动包含本次修改的 Iris 主进程，随后新建终端。开发模式需重新启动 `npm run dev`；仅刷新 renderer 不会加载主进程修改。已有终端的环境不会被追溯更新，没有 `IRIS_PROJECT_ROOT` 的旧终端仍走 cwd 回退。

- [x] 在新版 Iris 中新建 agy 文档会话，确认注入的 project root 为实际项目根目录且含正确聚焦正文。（2026-12-10 用户反馈 Gemini 已正常，本轮未重新实测）
- [x] 在新版 Iris 中新建 Claude Code 文档会话，确认根目录和聚焦正文定位正常。（2026-12-10 用户反馈已正常，本轮未重新实测）
- [ ] 在新版 Iris 中新建 Codex 文档会话，确认根目录和聚焦正文定位正常。

当前 `In Review` 表示代码修复和自动验证完成，等待实际 CLI 验收；不代表所有 CLI 和原生平台均已实测通过。

## 2026-12-10 Codex 上下文缺失复查

用户反馈 Claude 与 Gemini 已正常，但本次 Codex 会话未收到聚焦 issue 全文。重新进入排查，检查 Codex hook 注册与启用状态、启动环境、实际执行和输出消费链路；结合运行记录确定原因，再补充修复与验证证据。

### 根因与证据

本次是 Codex 共享后台进程未继承新终端的环境，与前一轮 hook 执行目录错误是两个独立问题。静态 `AGENTS.md` 仍能读取，但动态聚焦文档依赖的环境变量没有进入实际运行 hook 的后台进程。

- 本机 `codex-cli 0.175.0`；`~/.codex/hooks.json` 中 Iris 的 SessionStart 命令存在，`~/.iris/focus-context.ps1` 也已更新为优先使用 `IRIS_PROJECT_ROOT` 的版本。
- 正式版 `~/.iris/settings.json` 的自定义 Codex 命令已经带有 `--no-daemon`；开发版 `~/.iris-dev/settings.json` 中的启动器仍是 `{ id: 'codex', label: 'codex', command: 'codex' }`。`src/main/platform/paths.ts` 确认两种构建使用独立设置。
- 00:13:43 成功会话 `01a25b95-07b5-7352-8463-9288cfbaa76b` 的启动记录含 Iris 聚焦快照；Codex 日志数据库将其关联到 PID 59152，该进程命令带 `--no-daemon`。
- 00:43:09 本次失败会话 `01a25baf-f8d5-7072-99f3-60e17a371bc3` 的启动记录没有 Iris 快照；日志数据库将其关联到 PID 27696，实际命令为 `codex.exe app-server ... --managed-daemon`。本次工具环境中的 `FOCUS_DOC`、`IRIS_WORKSPACE_PATH`、`IRIS_PROJECT_ROOT` 均为空。
- [Codex 后台服务说明](https://github.com/openai/codex/blob/main/codex-rs/app-server-daemon/README.md)明确说明：共享客户端沿用后台启动时继承的环境，不提供逐客户端环境隔离；[上游 issue #48500](https://github.com/openai/codex/issues/48500)也记录了 hook 使用旧客户端环境的问题。
- 初期曾排查 hook 信任指纹；本轮没有得到“信任失效导致本次故障”的证据，没有修改 Codex 信任记录或绕过审核。已定位的故障链路是开发版裸命令接入共享后台，导致动态环境缺失。

### 本轮实施

1. Codex 预设改为 `codex --no-daemon`，使实际运行模型及 hook 的进程跟随当前 Iris 终端。
2. 设置初始化时只迁移 `id`、`label`、`command` 均保持原始 Codex 默认值的启动器，并保存迁移结果；保留顺序和其他字段，自定义命令、改名启动器和已删除启动器不改动。
3. 中英文 Codex hook 提示增加 `--no-daemon` 要求，并将重新审核提示准确限定为 hook 定义变更。
4. 更新 `status/开发与构建.md` 的实际启动机制说明。没有直接改写机器级配置，没有重启用户正在使用的 Iris/Codex 进程。

### 本轮验证

- 新增回归用例后先运行旧实现：设置测试有 2 项失败，分别暴露默认启动器和旧配置迁移仍使用裸 `codex`。
- 修复后 `npm test -- src/main/settings-manager.test.ts src/main/agent-injection.test.ts src/main/terminal-session-manager.test.ts`：3 个文件、87 项全部通过。覆盖默认命令、原始配置迁移及幂等持久化、自定义配置保留，以及既有脚本定位和终端环境注入。
- `npm run typecheck` 通过，含三个 TypeScript 项目与 `check:async`、`check:action-scope`、`check:layout`；本轮代码 `git diff --check` 通过。
- 从 Codex 配置目录直接执行当前机器的 PowerShell hook：清除三个 Iris 变量时 stdout 为 0 字节；设置真实项目根目录和本 issue 路径后，输出同时包含正确根目录、精确文档路径及当时磁盘上的完整正文（逐字比对通过）。这是脚本执行验证，不等同于新 Codex 会话端到端验收。

### 生效与剩余验收

需要重启包含本轮修改的 Iris 主进程，再新建文档会话；开发版重启 `npm run dev` 时会自动迁移原始 Codex 启动器。当前已经附着到共享后台的会话不会自动切换，也不会补回启动时丢失的快照。自定义启动器如仍使用共享后台，需要在其 Codex 调用中自行加入 `--no-daemon`。

- [ ] 重启开发版 Iris 后检查 Codex 启动器已自动迁移为 `codex --no-daemon`。
- [ ] 从本 issue 新建 Codex 文档会话，确认首轮提示词含正确项目根目录、聚焦路径和正文，再完成前文 Codex 验收项。
- [ ] 新建 Codex 工作区会话，确认注入正确工作区且不带其他文档的焦点快照。

本轮代码及自动验证完成，状态回到 `In Review`；仍未宣称重启后的真实 Codex 会话或原生 macOS/Linux 已验收。
