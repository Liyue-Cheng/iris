---
title: Claude Code 文件修改提醒能否关闭
status: In Review
---
## 背景

Claude Code 运行命令期间，如果它之前读过的文件被改了，它会把改动的代码片段显示出来，并作为 system-reminder 注入模型上下文。多 agent 并行时，这些改动多半是别的 agent 做的，属于噪音，还会占用上下文。

## 调研结论（2026-12-11）

**目前没有官方开关可以直接关掉这个提醒。**

- 官方的 settings 和环境变量文档里都没有专门针对这个提醒的选项。
- GitHub 上相关的需求都没有被实现：#59994 要求逐项控制 reminder，被 stale bot 以"not planned"关闭；#20850 抱怨文件修改提醒太占上下文，以重复为由关闭。
- 用 Hook 也压不住：Hook 只能往上下文里加内容或拦截工具调用。`FileChanged` Hook 在文档里标的是不能阻止。

**最值得试的候选：`bashEditDiffEnabled`**

- 官方描述是"在 Bash 命令运行期间记录哪些文件被改动了"，和我们看到的现象很吻合。对应的环境变量是 `CLAUDE_CODE_BASH_EDIT_DIFF`。
- 未验证：没有官方文档确认它会把发给模型的那条提醒也去掉。只有一条社区报告说它能停掉 Windows 上每次 Bash 调用时的快照。
- 试法：在用户级 `~/.claude/settings.json` 里加 `"bashEditDiffEnabled": false`，再找一个其他 agent 会改文件的场景跑命令，看提醒是否消失。

## 对上下文的影响

- **开着的代价：** 提醒会写进对话历史，后续每次请求都会带上，直到压缩或开新会话（推断，没有官方说明）。有用户反馈，一次保存就会注入几十到几百行代码。
- **关掉的风险：** 模型手里会留着旧版文件，之后用 Edit 改这个文件可能失败，也可能覆盖别的 agent 刚改的内容。
- **折中做法：** 尽量让各个 agent 改的文件不重叠；改文件前先重新读一遍；上下文太乱时用 `/compact` 压缩或开新会话。

## 来源

- https://code.claude.com/docs/en/settings-reference.md
- https://code.claude.com/docs/en/env-vars.md
- https://code.claude.com/docs/en/hooks.md
- https://github.com/anthropics/claude-code/issues/59994
- https://github.com/anthropics/claude-code/issues/20850

## 待办

- [x] 实测 `bashEditDiffEnabled: false` 能否去掉发给模型的那条提醒（2026-12-13 验证，不能）
- [ ] 如果需要保留 `@文件` 和技能列表，决定是否通过 `/feedback` 或 GitHub 提出单独关闭文件提醒的需求，附上 #59994 和 #20850

## 复查计划（2026-12-13）

核对官方设置说明，在隔离目录里用本机 Claude Code 做开关对照。分别检查 Bash 自己改文件和外部进程改已读文件时，下一次模型请求、终端与会话记录里各有什么，再评估关闭的影响。保持用户和项目配置不变。

## 复查结论（2026-12-13）

**文件改动提醒会进入模型上下文。`bashEditDiffEnabled: false` 关不掉它。`CLAUDE_CODE_DISABLE_ATTACHMENTS=1` 能关，但也会关闭其他自动附加内容。** 截至本次复查，未找到只关闭这一类提醒的官方选项。

### 两种改动信息如何区分

- **Bash 命令下方的差异**由 [`bashEditDiffEnabled`](https://code.claude.com/docs/en/settings-reference#basheditdiffenabled) 控制。打开时会记录命令运行期间 Git 工作区发生的变化，可能混入其他进程的改动。本次在终端、会话记录、`stream-json` 的 `tool_use_result.bashEditDiff` 和 [PostToolUse 的 `tool_response.bashEditDiff`](https://code.claude.com/docs/en/hooks#bash) 中均看到了这批差异。模型请求中没有该结构，也没有其余三个文件的新内容。关闭后，命令和钩子照常执行，钩子不再收到该字段，命令下方的差异消失。独立的 [`/diff` 工作区面板](https://code.claude.com/docs/en/interactive-mode#diff-panel) 仍能显示改动。
- **此前编辑过的文件又被修改**时，Claude Code 可以发送独立的 [system reminder](https://code.claude.com/docs/en/glossary#system-reminder)。本次会话记录中 `attachment.type` 为 `edited_text_file`，实际请求中为 `messages` 内用户角色的 `tool_result.content`，含 `<system-reminder>`、路径、行号和修改后的片段。只看终端或 SDK 输出会漏掉它。用 `PostToolUse.updatedToolOutput` 成功替换了 Bash 输出后，这条提醒仍在。

### 本机对照

Windows 11，Claude Code 2.1.331，Git Bash，手动权限模式。用临时 Git 仓库、临时配置和本机模拟的 Messages API，让真实 CLI 按固定顺序调用工具。检查发到 `/v1/messages` 的请求体，未访问真实模型，未估算计费或缓存命中。用户和项目中的 Claude 配置均未修改。

同一条前台 Bash 命令写入一个文件，另一个进程同时改三个文件，分别为本会话先 `Read` 再 `Edit`、只 `Read`、未读。每个文件写入不同标记，命令不打印这些标记。下表中“禁用附件”指 `CLAUDE_CODE_DISABLE_ATTACHMENTS=1`。

| Bash 差异设置 | 禁用附件 | Bash 钩子中的差异 | 下一次模型请求中的文件改动 |
| --- | --- | --- | --- |
| `true` | 否 | 4 个文件 | 仅此前用 `Edit` 修改过的文件 |
| `false` | 否 | 无 | 同一段带行号的提醒 |
| `true` | 是 | 4 个文件 | 无 |
| `false` | 是 | 无 | 无 |

仅切换 Bash 差异设置时，统一临时目录路径后，发给模型的这段工具结果完全一致。再执行一次命令、追加两轮用户消息，旧提醒仍留在原消息里，每份请求只出现一次。未验证压缩后的保留情况。只读过的文件在本次场景中没有触发代码片段，不能把所有读过的文件都算作必然触发。

手动模式下未设该键时，本次没有 Bash 差异。官方说明默认只在 auto 或 `bypassPermissions` 模式且 Claude Code 指示通过 Bash 编辑时记录。实测 [`CLAUDE_CODE_BASH_EDIT_DIFF=0`](https://code.claude.com/docs/en/env-vars) 覆盖 `true`，也只关掉了 Bash 差异。

[13 组脱敏对照与请求节选](./2026-12-11-Claude-Code文件修改提醒能否关闭.assets/observations.json)由本机交互终端和 `-p` 测试生成。逐组检查 8 份请求、钩子输入和会话记录，并对照终端或 JSON 输出。未收录原始日志、真实项目内容和密钥。

### 可选做法与影响

如果只想减少终端中每条 Bash 命令后的差异，可关闭 `bashEditDiffEnabled`。如果目标是减少并行会话的上下文干扰，优先使用[独立 Git worktree](https://code.claude.com/docs/en/common-workflows#run-parallel-sessions-with-worktrees)，同时保留冲突提示。确实要关闭模型端提醒，可在 PowerShell 7 中仅对新会话试用以下命令。

```powershell
claude --settings '{"env":{"CLAUDE_CODE_DISABLE_ATTACHMENTS":"1"}}'
```

- [官方 SDK 文档](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts#turn-off-the-context-your-agent-replaces)说明此变量也影响任务列表提醒、可用技能列表和 `@文件` 展开。本机实测 `@文件` 只剩文本，技能描述消失，根目录 `CLAUDE.md` 与模拟 Iris 的 `SessionStart` 纯文本钩子输出仍在。没有对真实 Iris 会话做端到端测试。该变量在[项目和项目本地设置](https://code.claude.com/docs/en/env-vars)里会被忽略。
- 关闭附件后，模型可能基于旧内容编辑。追加测试中，`Edit` 修改未冲突的行成功并返回文件已变化的提示，匹配文本已被替换时则拒绝写入并要求重读。共享工作区中应在依赖周边内容前重读。不能据此保证所有写入方式都能避免覆盖。
- [`--bare`](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode) 也能去掉提醒，影响范围更广，连普通用户钩子、`CLAUDE.md` 自动发现和后台任务都会受影响，不建议作为 Iris 日常会话的默认选项。
