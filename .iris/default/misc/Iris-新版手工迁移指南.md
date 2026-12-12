---
title: Iris 新版手工迁移指南
status: Active
---

# Iris 新版手工迁移指南

适用于还在使用 `external.txt` 或 `links.txt` 的项目。**先找出旧条目实际指向的文件或目录，再写新清单。** 只改文件名可能让路径失效，也可能悄悄指向同名文件。新版不会自动迁移或尝试旧基准。

| 原位置 | 新位置 | 处理方式 |
|---|---|---|
| `.iris/<工作区>/external.txt` | 同目录的 `quick-access.txt` | 原来从工作区目录出发，改为从项目根目录出发 |
| `<文档名>.assets/links.txt` | 同目录的 `artifacts.txt`、正文链接或工作区入口 | 原来从所属文档目录出发，先逐条分用途，再换算路径 |
| `<文档名>.assets/` 中的图片、附件和子目录 | 保留原位置 | 资源仍归文档所有，需要验收时可登记为产物 |
| Markdown、HTML 正文中的链接 | 保留原基准 | 仍相对文档目录，单纯迁移清单时不用改写已有正文链接 |

## 1. 确定项目范围并备份

项目根目录是直接包含 `.iris/` 的目录。关闭正在操作这个项目的 Iris 窗口，暂停会改写项目的 Agent。备份整个 `.iris/` 和准备同步的入口文件，包含 Git 忽略的本地工作区。记录各工作区现有的常用入口，以及每份文档关联的实际目标。可在项目根目录的 PowerShell 里用下面的只读命令盘点。

```powershell
Get-ChildItem -LiteralPath .iris -Recurse -Force -File |
  Where-Object { $_.Name -in 'external.txt','links.txt','quick-access.txt','artifacts.txt' } |
  Select-Object -ExpandProperty FullName
```

只处理工作区根目录的入口清单和文档伴生目录第一层的产物清单。导入的子目录中碰巧同名的文件留在原处。若已有新清单，先检查它的来源和内容，保留有效记录、注释、空行与原顺序。若它原本是普通附件，先备份并核对正文引用，处理好重名再继续。

**还没有 `.iris/default/` 的旧布局项目**应先记录旧目录下各条目的完整目标，再按[布局 v2 手工迁移指南](./手工迁移指南.md)整理工作区与文档。把随目录移动的目标映射到新位置。旧指南关于 `external.txt`、`links.txt` 和 External 区域的说明仅用于辨认旧数据，清单转换和验收以本篇为准。已有 `.iris/<工作区>/<类型>/` 结构的项目可直接进行下一步。此次清单迁移不要求修改 `layoutVersion` 或 `order.txt`。

## 2. 逐个工作区迁移 QUICK ACCESS

假设项目在 `E:/demo`，旧清单是 `E:/demo/.iris/default/external.txt`。从 `E:/demo/.iris/default/` 解析每一行。`../../dist` 指向 `E:/demo/dist`，在新清单中写 `dist`。另一个工作区应从它自己的目录独立计算。

**原来的 `.iris/default/external.txt`**

```text
# 常用入口
../../AGENTS.md
../../dist

report/check.md
D:/Research/资料
```

**新的 `.iris/default/quick-access.txt`**

```text
# 常用入口
AGENTS.md
dist

.iris/default/report/check.md
D:/Research/资料
```

两份新清单都使用相同的写法。

- 保存为 UTF-8 纯文本，每行一个文件或目录。路径不加引号，空格和中文原样写，建议统一用 `/`。
- 项目内用项目根目录相对路径，包含 `.iris/` 内的目标。旧清单里写成 `E:/demo/dist` 的项目内绝对路径也改为 `dist`。项目外用本机绝对路径，不能用 `../` 越出项目。没有连接的外盘或网络目录先标记待核对。
- 空行和首个非空白字符为 `#` 的整行是注释。没有行尾注释，`dist/说明 #1.pdf` 是完整文件名。项目根目录下的 `#入口.md` 写成 `./#入口.md`。
- 按实际目标查重，保留第一次出现的位置。若已有新清单，只追加未登记的目标。排序或分组有冲突时逐项确认，保留未确认的原始记录。

## 3. 按用途拆分每份文档的旧关联

以 `.iris/default/issue/build.md` 和 `build.assets/links.txt` 为例。旧清单从 **`.iris/default/issue/`** 解析。旧 `links.txt` 的每个非空行都是路径，不能把以 `#` 开头的行直接丢掉。若文档位于更深的栏目，从它的实际目录起算。

| 旧 `links.txt` 条目 | 用途 | 迁移结果 |
|---|---|---|
| `../../../dist/app.zip` | 交付压缩包 | 产物清单写 `dist/app.zip` |
| `../../../dist/windows` | 整个输出目录 | 产物清单写 `dist/windows` |
| `./build.assets/preview/index.html` | 待评审预览 | 产物清单写 `.iris/default/issue/build.assets/preview/index.html` |
| `../report/check.md` | 交付分析报告 | 产物清单写 `.iris/default/report/check.md` |
| `../../../docs/spec.md` | 仅在这篇文档里参考 | 正文写 `[规范](../../../docs/spec.md)` |
| `../../../scripts` | 经用户确认的常用目录 | 当前工作区 `quick-access.txt` 写 `scripts` |

上例迁移后的 `.iris/default/issue/build.assets/artifacts.txt` 如下。

```text
# 待验收
dist/app.zip
dist/windows
.iris/default/issue/build.assets/preview/index.html
.iris/default/report/check.md
```

同一份预览在正文里仍写 `[预览](./build.assets/preview/index.html)`。例如文档位于 `.iris/default/issue/windows/build.md` 时，正文访问项目压缩包要写 `../../../../dist/app.zip`，清单中仍是 `dist/app.zip`。

**登记只改变展示方式。** 自有预览随文档删除，需独立保留的成果应放在 `.iris/` 外。其他 Iris 文档可以直接登记，打开时会跳转到原文档。遇到另一篇文档的私有资源，可登记其所属文档。不要登记本文档自身、清单或 Iris 管理元数据。迁移清单不需要搬动或删除任何目标文件。没有需要验收的产物时，可以不建 `artifacts.txt`。

## 4. 核对后再收起旧清单

1. 用新版 Iris 打开项目，逐个工作区检查 **QUICK ACCESS** 的顺序、文件和目录。原来展开的快捷目录需要重新展开一次。抽查同名文件时用“定位”比较真实路径，不能只看能否打开。
2. 打开相关文档的“资源与产物”面板，核对产物、目录层次和正文链接。已登记的自有资源只计一次。遇到缺失、路径无效或用途不明的条目，保留旧记录，核对盘符、目录层级和目标内容后再决定。
3. 全部确认后，将旧清单归档到 `.iris/` 外的备份位置。留在 `.assets/` 中的 `links.txt` 会按普通资源展示。不要删除整个 `.assets/`，也不要用通配符批量删除同名文件。
4. 在「设置 → 软件提示词」中核对参与同步的入口文件，更新到含新版清单规则的协议。保留项目自写指令，检查其中是否仍要求 Agent 写旧清单。重新打开项目，再确认入口和产物。
5. 需要回退时，先保留迁移后的修改，关闭项目，用备份恢复原清单、改动过的正文与入口文件，并配合原版本使用。新版不会读取恢复的旧清单。
