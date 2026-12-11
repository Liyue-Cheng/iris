---
title: 将asset改名为artifact
status: In Review
---
我现在正在考虑这么做，这是为什么呢？主要是因为这个asset面板现在它主要是用来展示一些和这个东西相关的一些需要人工查看或者输出的一些东西，比如说我开了一个把这个东西打包的issue，然后一般来讲我就会说把这个打包好的文文件给连接到asset里面。

所以现在的话，这个东西它不仅仅是一个文档资产，而是整个意图的，这个相当于一个需要人工查看的产物目录，你现在谈谈你对这个东西的理解，你觉得需不需要改？

## 2026-12-11 讨论结论与协议草稿

**结论（暂定）**：asset 面板实际混着两类东西：①被正文引用的内嵌资源（截图、插图）；②需要人工查看或验收的产物（安装包、导出文件，主要通过 `links.txt` 关联）。现在的用法以②为主，名字确实不贴切。但不建议整体改名为 artifact，原因有三：
- 协议第一句已经用 "PM artifacts" 指 `.iris/` 下的文档本身，再用它指附属产物会造成一词两义。
- 对①类内嵌图片不贴切。
- `.assets/` 是磁盘格式，`layout.ts` 的保留后缀校验、文件名维护、删除流程和现有项目里的相对链接都依赖它，改名需要做迁移。

建议改面板这一层（叫法和分组），磁盘格式不动；同时在协议中写明产物登记的用法。

**协议草稿（待审，未写入任何入口文件）**：计划先作为项目提示词（`<iris-project>` 块）试行，审查通过后再放进去；`<iris-software>` 暂不改动。

- 已确认 `links.txt` 的解析（`src/main/asset-manager.ts` 中的 `readAssociatedLines`）不支持注释行，所以草稿要求只写裸路径。

```markdown
## Deliverables for human review

A document's companion directory doubles as its output shelf: the place a person looks for what the work produced. When work driven by an issue produces something a person needs to inspect, run, or approve (a packaged build, an exported file, a generated report, a screenshot, an output directory), make it reachable from that issue. This is a standing request that covers creating the issue's companion directory and `links.txt` for this purpose.

- Register each deliverable's path in `<name>.assets/links.txt`, one path per line, relative to the issue's directory. `links.txt` has no comment syntax; write bare paths only. Preserve existing lines and their order, and append new ones at the end.
- Link outputs where they were produced rather than copying them. Copy a file into `<name>.assets/` only when it is small and would otherwise be lost, such as output written to a temporary directory.
- Register only finished outputs meant for a person. Do not register logs, intermediate files, or source files changed by ordinary code edits.
- In the issue update, name each registered deliverable, say how it was produced, and add one unchecked task per deliverable that needs review.
- Registering a path does not authorize moving or deleting its target later. Rebuilding an output in place is fine; remove a stale `links.txt` line only when its target no longer exists or the user asks.
```

- [ ] 审查上面的协议草稿，决定是否放进项目提示词试行
- [ ] 试行后观察几次带打包或导出的 issue，看 agent 是否会主动登记产物，再决定是否并入 `<iris-software>`
- [ ] 决定面板叫法和分组是否调整（"产物 / Outputs"，分"关联产物"和"内嵌资源"两组）

## 2026-12-11 补充：趁未发布改格式的考量

**背景**：软件还没公开发布，仓库都是自己的，现有的 `.assets/` 目录和链接可以让 agent 一次手工迁移完，不需要兼容旧版本。发布之后再改，代价会大很多。

**这个窗口改变了什么**：上一节"不建议改名"的三条理由里，只有第三条（磁盘格式要迁移）是成本问题，现在基本可以忽略。另外两条（与 "PM artifacts" 撞词、对内嵌图片不贴切）是语义问题，跟什么时候改无关。所以这个窗口的意义是：改不改可以只看语义，不用看成本。也正因为发布后会定死，现在更要选对。

**发布后哪些东西会定死、哪些不会**：
- 会定死：磁盘目录后缀（`.assets/`）、`links.txt` 文件名、协议用词（它会写进用户的入口文件，agent 也会形成习惯）。
- 不会定死：面板标题、分组、i18n 文案，这些发布后随时能改。
- 严格说，发布后也不是完全改不了：Iris 已有文件名维护机制，会移动 companion 目录并改写引用，以后可以复用来做迁移。但要写迁移代码、兼容旧版本，用户的 git 历史会出现一大片改动，老习惯的 agent 还会往旧目录里写，所以只是"很贵，而且越来越贵"。

**倾向判断**：同名伴生目录装的是"这份文档名下的所有文件"，包括截图、附件和复制进来的产物。asset 作为中性的容器名反而更准。"需要人工查看的产物"是其中一部分文件的角色，适合体现在面板分组和协议规则里，不适合拿来给整个容器命名。

可选方向：
1. 保留 `.assets/`：这是想清楚之后的选择，不是因为怕麻烦。
2. 考虑给 `links.txt` 改名（如 `outputs.txt`）：如果它主要用来登记产物，新名字更直白；但关联路径不一定都是产物，也可能是参考资料，所以保留 `links.txt` 也说得通。这一项现在改最便宜。
3. 不管 artifact 这个词以后用不用，都把协议里的 "PM artifacts" 改成 "PM documents"。
4. 如果认定"产物"就是这个目录的核心概念，就一次改彻底：目录改成 `.artifacts/`，协议用词、代码标识符、i18n、测试、README 一起改，仓库里现有的目录和链接也全部迁移。粗略估计涉及 60 来个文件、几百处引用，现在可行。要避免的是只改一半，比如界面叫 artifact、磁盘上仍是 assets。

**顺带建议**：发布前把所有会定死的东西列一张清单集中审一遍，包括目录结构和类型文件夹名、伴生目录后缀、`links.txt` / `external.txt` / `order.txt` 等文件名、frontmatter 字段和状态值、`<iris-software>` / `<iris-project>` 标签名、协议核心用词。

- [ ] 决定伴生目录后缀：保留 `.assets/`，还是整体改为 `.artifacts/`（若改，需一次改彻底并迁移现有目录和链接）
- [ ] 决定 `links.txt` 是否改名
- [ ] 决定是否把协议中的 "PM artifacts" 改为 "PM documents"
- [ ] 发布前整理"会定死的格式与用词"清单并集中审查
