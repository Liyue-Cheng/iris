---
title: Claude Code 文件修改提醒能否关闭
status: Todo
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

- [ ] 实测 `bashEditDiffEnabled: false` 能否去掉发给模型的那条提醒
- [ ] 如果没效果，考虑用 `/feedback` 或 GitHub issue 提需求，附上 #59994 和 #20850
