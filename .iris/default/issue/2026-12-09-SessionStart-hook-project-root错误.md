---
title: SessionStart hook 注入的 project root 显示为配置目录
status: Todo
---

# SessionStart hook 注入的 project root 显示为配置目录

## 现象

在 Iris 中从聚焦文档 `.iris/default/issue/2026-12-09-未命名.md` 启动 Antigravity CLI（`agy`）终端会话时，SessionStart hook 注入的系统消息出现路径错误：

```text
Iris: This terminal was started by Iris; project root: C:\Users\liyue\.gemini\config; focused document: .iris/default/issue/2026-12-09-未命名.md
...
<iris-focus path=".iris/default/issue/2026-12-09-未命名.md">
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

- [ ] 确认是否采用新增 `IRIS_PROJECT_ROOT` 环境变量并优先于 `cwd` 的方案
- [ ] 检查已有脚本升级与兼容性（旧版 `focus-context.ps1/.sh`、`agent:injection-state` 的 `stale` 检测、POSIX 脚本与测试）
- [ ] 在 `agy` 以及其他已接入 hook 的 CLI（Claude Code、Codex 等）上实测验证修复效果
