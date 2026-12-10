---
title: Markdown 渲染兼容性测试
reflects: 43459b6bd65aff2979a6d58dcec506c281f6442d
tags:
  - markdown
  - compatibility
status: Active
---
# Markdown 渲染兼容性测试

本文档用于人工检查 Iris 对 CommonMark、GFM 及常见 Markdown 扩展的解析、排版与安全处理。某些扩展可能不受支持；原样显示也属于有效测试结果。

受管图片与附件使用同目录 `<文档名>.assets/` companion 目录和标准相对链接。Crepe 的
粘贴、拖入和上传先经主进程按内容 hash 落盘，成功后才插入链接；本地读取限制在项目
真实路径内并拒绝 SVG、符号链接和超过 10 MiB 的图片。文档头部资产面板按 AST 引用
显示 `referenced`、`orphan`、`missing`、`unmanaged`，支持收编旧相对图片与 data URL，
但不自动下载 HTTPS 或自动清理孤儿。

## 1. 标题与文本

# 一级标题 H1

## 二级标题 H2

### 三级标题 H3

#### 四级标题 H4

##### 五级标题 H5

###### 六级标题 H6

普通段落包含 **粗体**、*斜体*、***粗斜体***、~~删除线~~、`行内代码`、<u>下划线 HTML</u>、H~~2~~O（下标扩展）与 X^2^（上标扩展）。

这是第一行，行末有两个空格。\
这是同一段中的硬换行。

这是下一段，包含中文、English、数字 123、标点符号：，。！？；：“”‘’（）【】以及特殊字符 & < > ©。

反斜杠转义：\*不是斜体\*、# 不是标题、\[不是链接]。

连续横线：---、破折号 --、省略号 ...。

## 2. 链接与自动链接

* [普通链接](https://example.com)

* [带标题的链接](https://example.com "Example 标题")

* <https://example.com>

* <test@example.com>

* 裸 URL：<https://example.com/path?q=markdown#anchor>

* [跳转到表格](#7-表格)

* [引用式链接](https://example.com "引用链接标题")

* [空引用式链接](https://example.org)

### Markdown 导航测试

以下链接用于区分外部导航、当前文档 fragment、项目内 Markdown 文档及应被拒绝的目标。点击应由 Iris 统一处理，不应让当前 Electron 窗口离开应用。

| 场景                | 测试链接                                                                        | 预期结果                                      |
| :---------------- | :-------------------------------------------------------------------------- | :---------------------------------------- |
| 当前文档英文与数字标题       | [跳转到 7. 表格](#7-表格)                                                          | 保持当前文档，并定位到“7. 表格”。                       |
| 当前文档中文标题          | [跳转到中文标题](#中文标题)                                                            | 保持当前文档，并定位到下方“中文标题”。                      |
| 当前文档中英文、空格与标点标题   | [跳转到复杂标题](#中文-english-123-标点测试)                                             | 使用固定 slug 规则定位到下方复杂标题。                    |
| 当前文档重复标题一         | [跳转到第一个重复标题](#重复标题)                                                         | 定位到下方第一个“重复标题”。                           |
| 当前文档重复标题二         | [跳转到第二个重复标题](#重复标题-2)                                                       | 使用稳定的去重 slug 定位到下方第二个“重复标题”。              |
| 当前文档显式锚点          | [跳转到显式锚点](#iris-explicit-anchor)                                            | 若 Iris 支持 `{#id}`，定位到下方显式锚点标题；否则保持稳定降级。   |
| 当前文档不存在的 fragment | [跳转到不存在的标题](#不存在的标题)                                                        | 不离开当前文档，并给出无目标反馈或保持当前位置。                  |
| 相对路径回到当前文档        | [通过相对路径跳转到表格](./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md#7-表格)                                 | 解析为当前文档并定位到“7. 表格”。                       |
| 跨文档无 fragment     | [打开 Markdown 文内链接 issue](../issue/2026-08-06-Markdown-文内链接不能定位跳转.md)         | 打开目标 Markdown 文档。                         |
| 跨文档带 fragment     | [打开 issue 的分析补充](../issue/2026-08-06-Markdown-文内链接不能定位跳转.md#2026-08-06-分析补充) | 打开目标文档，并在编辑器 ready 后定位到“2026-08-06 分析补充”。 |
| 外部 HTTPS          | [在系统浏览器打开 Example](https://example.com/iris#navigation-test)                | 交给系统浏览器，Iris 当前窗口保持不变。                    |
| 越出项目根             | [拒绝项目外相对路径](../../../../outside.md#target)                                     | 拒绝导航，不读取项目外文件。                            |
| 绝对路径              | [拒绝绝对路径](C:/Windows/System32/drivers/etc/hosts)                             | 拒绝导航，不读取本机绝对路径。                           |
| 非 Markdown 文件     | [拒绝非 Markdown 文件](../../../package.json#name)                                  | 拒绝内部文档导航。                                 |
| 危险协议              | [拒绝 javascript 协议](javascript:alert\('Iris-navigation-test'\))              | 不执行脚本，也不触发 Electron 默认导航。                 |
| 本地文件协议            | [拒绝 file 协议](file:///C:/Windows/System32/drivers/etc/hosts)                 | 不打开或读取本地文件。                               |

#### 中文标题

这是中文 fragment 的定位目标。

#### 中文 English 123，标点！测试？

这是包含中英文、空格和标点的 slug 定位目标。

#### 重复标题

这是第一个重复标题。

#### 重复标题

这是第二个重复标题，用于检查去重后缀是否稳定。

#### 显式锚点测试 {#iris-explicit-anchor}

这是显式 heading ID 的兼容性测试；不支持该扩展时应稳定降级。

## 3. 列表

* 无序项目 A

* 无序项目 B

  * 二级项目 B.1

    * 三级项目 B.1.1

* 含多个段落的项目

  这是同一列表项内的第二段。

1. 有序项目一

2. 有序项目二

   1. 嵌套有序项目
   2. 第二个嵌套项目

3. 有序项目三

4. 非 1 起始的有序列表

5. 应继续显示为 6

* [x] 已完成任务

* [ ] 未完成任务

* [x] 大写 X 的已完成任务
  * [ ] 嵌套任务

## 4. 引用

> 一级引用
>
> 引用中的第二段，含 **粗体** 和 `代码`。
>
> > 二级嵌套引用
> >
> > * 引用中的列表
> >
> > * 第二项

## 5. 分隔线

上方内容。

***

三个星号：

***

三个下划线：

***

## 6. 代码

行内代码：`const value = "中文";`。含反引号的代码：`` `inline` ``。

```javascript
const greeting = 'Hello, Iris'
console.log(greeting)
```

```typescript
interface DocumentMeta {
  title: string
  reflects?: string
}

const meta: DocumentMeta = { title: '兼容性测试' }
```

```powershell
$document = Get-Content -Raw '.iris/status/Markdown 渲染兼容性测试.md'
Write-Output $document.Length
```

```json
{
  "name": "iris",
  "enabled": true,
  "features": ["markdown", "mermaid"]
}
```

```diff
- oldValue: false
+ newValue: true
```

```text
无语言高亮的等宽文本
    保留缩进与空格
```

```
这是四空格缩进代码块。
第二行应保持等宽。
```

所见即所得编辑器中的代码块隐藏 CodeMirror gutter（包括行号及其占位），左侧以加粗且与代码正文对齐的独立文字标签显示语言，右侧常显无底板的复制图标；语言选择弹层不受代码块边界裁剪，内容区域保留适中的左右内边距，当前行仅在代码块获得焦点时高亮。

应用级 DropdownMenu 默认使用非模态模式，打开主题、状态、标签、分支等下拉菜单时不会对编辑器施加全局滚动锁，也不会触发可见 CodeMirror 代码块退化为 placeholder 后重建；需要模态交互的调用方仍可显式覆盖。

Iris 在 Crepe 中注册自有的 `code_block` NodeView 工厂来控制代码块虚拟化生命周期。Milkdown 仍负责代码块 UI、语言加载和首次进入视口时的惰性初始化；代码块初始化后由 Iris 禁止离屏 teardown，因此滚出视口超过 5 秒也不会替换为 placeholder。策略只作用于 Iris 创建的 NodeView 实例，不修改 Milkdown 全局 prototype；代码块被删除或文档销毁时仍正常释放资源。运行态验证确认离屏 6.5 秒和打开应用下拉菜单后均保持同一个 CodeMirror DOM 实例。

## 7. 表格

| 左对齐             |   居中   |   右对齐 | 格式内容                      |
| :-------------- | :----: | ----: | ------------------------- |
| Alpha           |  Beta  |   123 | **粗体**                    |
| 中文              |  居中内容  | 45.67 | `code`                    |
| 较长文本用于测试列宽和自动换行 |    C   |    -8 | [链接](https://example.com) |
| 转义竖线            | A \| B |     0 | ~~删除线~~                   |

紧凑表格：

| A | B |
| - | - |
| 1 | 2 |

表格单元格中的长结构：

以下样例用于检查长内容是否导致表格横向撑破、单元格换行异常、格式解析错误或编辑/阅读模式切换跳动：

| 场景      | 长内容                                                                                                                                             | 观察点                              |
| :------ | :---------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------- |
| 不可断字符串  | `abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789`                  | 长 token 应在单元格内换行或由容器横向滚动，不得撑破页面。 |
| 长中文文本   | 这是一段用于测试表格单元格自动换行的中文文本，内容足够长以覆盖窄屏和宽屏布局，并检查行高是否稳定。                                                                                               | 中文应按字符换行，不能遮挡相邻列或导致列宽无限增长。       |
| 长链接     | [长路径与查询参数示例](https://example.com/markdown/compatibility/table/cell/with/a/very/long/path?source=iris\&mode=compatibility\&case=long-structures) | 链接文本应保持可点击，目标地址不应撑宽表格。           |
| 长行内代码   | `const documentMeta = { title: "Markdown 渲染兼容性测试", reflects: "c07af2434e26b5bfb6d5899fa131954062396ade" }`                                      | 等宽文本应保持格式，并在可用宽度不足时稳定降级。         |
| 混合格式与转义 | ***加粗斜体的长文本内容***、~~删除线内容~~、`inline code`、[链接](https://example.com) 与 A \| B                                                                     | 粗体、删除线、代码、链接和转义竖线应同时正确解析。        |

## 8. 图片

本地 PNG（相对当前文档路径）：

![1.00](../../../build/preview.png "本地 PNG 标题")

本地 SVG：

![1.00](../../../build/mark.svg "本地 SVG 标题")

指定尺寸的 HTML 图片：

<img src="../../../build/icon.png" alt="Iris 图标 HTML" width="96" height="96">

可点击图片：

[![Iris 图标链接](../../../build/icon.png)](../../../build/preview.png)

远程图片：

![1.00](https://placehold.co/480x160/png?text=Iris+Markdown+Test)

失效图片（应显示替代文本或破图状态）：

![1.00](../../../build/not-found-image.png)

## 9. Mermaid 图表

流程图：

```mermaid
flowchart LR
    A[读取 Markdown] --> B{解析成功?}
    B -->|是| C[渲染文档]
    B -->|否| D[显示错误]
    C --> E((完成))
    D --> A
```

时序图：

```mermaid
sequenceDiagram
    actor User as 用户
    participant Iris
    participant Renderer as 渲染器
    User->>Iris: 打开文档
    Iris->>Renderer: 提交 Markdown
    Renderer-->>Iris: 返回 HTML
    Iris-->>User: 展示结果
```

状态图：

```mermaid
stateDiagram-v2
    [*] --> Todo
    Todo --> InProgress
    InProgress --> InReview
    InReview --> Done
    Done --> [*]
```

饼图：

```mermaid
pie showData
    title Markdown 测试覆盖
    "基础语法" : 40
    "扩展语法" : 35
    "图表媒体" : 25
```

## 10. 数学公式扩展

行内公式：$E = mc^2$，以及 $\sum\_{i=1}^{n} i = \frac{n(n+1)}{2}$。

块级公式：

$$
\int\_{-\infty}^{\infty} e^{-x^2},dx = \sqrt{\pi}
$$

LaTeX 围栏：

```math
\mathbf{A}\vec{x} = \vec{b}
```

## 11. 脚注与定义扩展

这里有一个普通脚注[^1]，还有一个较长的命名脚注[^long-note]。

[^1]: 这是第一条脚注。

[^long-note]: 这是命名脚注的内容。

    缩进段落应继续属于同一个脚注。

术语
: 这是定义列表扩展的定义。

Markdown
: 一种轻量级标记语言。
: 同一术语的第二个定义。

## 12. 提示块扩展

> \[!NOTE]
> 这是 NOTE 提示块。

> \[!TIP]
> 这是 TIP 提示块，包含 **格式文本**。

> \[!WARNING]
> 这是 WARNING 提示块。

::: info
这是容器式提示块扩展。
:::

## 13. HTML 兼容性与安全

<details>
<summary>点击展开 details</summary>

展开后应看到 **Markdown 粗体**（是否解析取决于实现）和 HTML 内容。

</details>

<kbd>Ctrl</kbd> + <kbd>K</kbd>、<mark>高亮文本</mark>、<del>HTML 删除线</del>。

<table>
  <tr><th>HTML 表头</th><th>值</th></tr>
  <tr><td>原生表格</td><td>42</td></tr>
</table>

以下脚本不应执行，文本或标签可能被安全过滤：

```html
<script>alert('Markdown XSS test')</script>
<img src="x" onerror="alert('XSS')">
<a href="javascript:alert('XSS')">危险协议链接</a>
```

## 14. Emoji、Unicode 与方向

Emoji：😀 🚀 ✅ ⚠️ ❤️ 👍🏽；短代码扩展：`:smile:` `:rocket:` `:warning:`。

多语言：简体中文、繁體中文、日本語、한국어、العربية、עברית、Русский、Español。

组合字符：café、naïve、Ångström；数学符号：∞ ≠ ≤ ≥ √ π；货币：¥ \$ € £。

超长不可分词字符串：`abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789`

## 15. 特殊解析边界

URL 与标点：<https://example.com/test。>

邮箱与标点：<test@example.com>。

HTML 实体：& < > " © ☃。

连续空格测试：A     B（普通文本通常折叠空格）。

空代码块：

```
```

嵌套格式：***粗斜体中的*** ***[链接](https://example.com)*** 与 ~~删除线中的~~ ~~`代码`~~。

## 16. 人工验收清单

* [x] 六级标题层级、字号和锚点正确。

* [x] 粗体、斜体、删除线、行内代码与转义字符正确。

* [x] 普通链接、自动链接、引用链接和页内锚点可用。

* [ ] 当前文档 fragment 能定位到中文、复杂标题及指定的重复标题。

* [ ] 显式 heading ID 能按约定定位，或在不支持时稳定降级。

* [ ] 相对 Markdown 链接能打开目标文档，带 fragment 时在编辑器 ready 后准确定位。

* [ ] 连续快速点击不同的跨文档 fragment，不会由旧请求覆盖最后一次导航目标。

* [ ] 不存在的 fragment 不会触发 Electron 默认导航或让当前窗口离开 Iris。

* [ ] 越出项目根、绝对路径、非 Markdown 文件、javascript 与 file 协议均被拒绝。

* [ ] HTTP(S) 外部链接由系统浏览器打开，Iris 当前窗口和文档状态保持不变。

* [x] 有序、无序、嵌套和任务列表布局正确。

* [x] 引用、嵌套引用和三种分隔线正确。

* [x] 各语言代码块高亮合理且不会横向撑破页面。

* [x] 表格对齐、换行、转义竖线和窄屏滚动正确。

* [ ] 表格单元格中的长文本、不可断字符串、长链接、长行内代码和混合格式不会撑破布局或破坏解析。

* [ ] 本地 PNG、本地 SVG、HTML 图片、图片链接和远程图片正确显示。 无法显示

* [ ] 失效图片能显示合理的替代或错误状态。

* [ ] 受管图片粘贴后关闭并重开仍显示，正文链接为 companion 相对路径且不含 `blob:`。

* [ ] 资产面板能正确显示引用、孤儿、缺失、非受管状态，并完成收编与回收站清理。

* [ ] Mermaid 流程图、时序图、状态图和饼图正确渲染。 无法显示

* [ ] 数学公式能渲染，或以不破坏文档的源码形式降级。 无法显示

* [ ] 脚注和定义列表能渲染，或稳定降级为普通文本。 无法显示

* [ ] GitHub 提示块和容器提示块能渲染，或稳定降级。 无法显示

* [ ] details、kbd、mark 和 HTML 表格按安全策略处理。显示的是纯文本

* [x] 示例中的脚本、事件属性和 javascript 协议不会执行。

* [x] Emoji、多语言、RTL 文字和特殊符号不会乱码。

* [x] 超长字符串、长表格和图片不会破坏页面布局。

* [x] 浅色与深色主题下正文、代码、表格和 Mermaid 均清晰可读。

* [x] 编辑模式与阅读模式的内容一致，切换时无明显跳动。

## 17. 0.1.18 文件名与引用整理测试样例

本节配合 [手工测试清单](../issue/2026-12-09-手工测试.md#二文件名与引用整理) 设计，集中覆盖 `0.1.18`「整理文件名与引用」涉及的各类引用形态与边界保护场景。

> 使用提示：
> 1. 本文档当前文件名含空格，与标题对应的目标文件名 `Markdown-渲染兼容性测试.md` 天然不一致；同工作区的 [2026-12-09-未命名](../issue/2026-12-09-业务逻辑与可拓展功能分析.md) 也处于标题与文件名未对齐状态。**无需先改标题**，直接点击「整理文件名与引用」即可在预览 diff 中核对本节所有引用改写。
> 2. 若需测试**括号转义**，可临时将本文档标题改为 `Markdown 渲染兼容性测试 (v2)` 后刷新预览，观察 Markdown 中的 `\(v2\)` 与 CSS 中的 `%28v2%29` 转义。
> 3. 若需测试 **`.assets/` 同伴目录随文档移动** 及内部引用联动，请先通过文档头部附件面板往本文档导入至少一张图片（生成同伴 `.assets/` 目录）后再打开预览。
> 4. 若在所见即所得模式下编辑并保存本文档，Milkdown 可能会将引用式链接标准化为行内链接；测试引用式链接改写时建议在源码模式下检查或直接从干净副本触发整理。

### 17.1 Markdown 普通链接、图片与引用式链接

* 普通相对自引用（尖括号保留空格）：[尖括号自引用](<./Markdown-渲染兼容性测试.md>)
* 普通相对自引用（百分号编码空格）：[百分号编码自引用](./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md)
* 带查询参数、锚点与标题的自引用：[带 query 与 fragment](./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md?mode=test#17-0118-文件名与引用整理测试样例 "自引用提示")
* 嵌套方括号标签的自引用：[外层 [嵌套标签] 自引用](./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md#7-表格)
* 中文全百分号编码自引用：[中文全编码自引用](./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md#17-0118-文件名与引用整理测试样例)
* 同工作区其他文档（含待改名 issue）：
  * [待改名 issue：2026-12-09-未命名](../issue/2026-12-09-业务逻辑与可拓展功能分析.md)
  * [当前手工测试清单](../issue/2026-12-09-手工测试.md#二文件名与引用整理)
  * [文档资产路径迁移说明](../report/2026-12-08-文档资产路径迁移说明.md)
  * [状态文档：开发与构建](../status/开发与构建.md)
* 跨工作区文档入链：
  * [跨工作区（iris-agent）：agent开发探讨](../../iris-agent/misc/agent开发探讨.md)
  * [跨工作区（private）：社交媒体运营指南](../../private/misc/社交媒体运营指南.md)
* 引用式链接（Reference-style definitions）：
  * [引用式自引用][ref-self]
  * [引用式全编码自引用][ref-self-encoded]
  * [引用式待改名 issue][ref-unnamed-issue]
  * [引用式跨工作区文档][ref-cross-ws]

同伴 `.assets/` 与跨文档 `.assets/` 图片引用（本文档生成 `.assets/` 目录后，前两条将随文档一并改写）：

![同伴目录图片占位（未编码路径）](./Markdown%20渲染兼容性测试.assets/sample.png)

![同伴目录图片占位（含中文与空格编码）](./Markdown%20%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.assets/demo%20image.png)

![跨文档真实资产图片](../issue/2026-12-09-实现新的布局方式.assets/columns.png)

[ref-self]: ./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md#17-0118-文件名与引用整理测试样例 "引用式自引用标题"
[ref-self-encoded]: ./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md?from=ref#7-表格
[ref-unnamed-issue]: ../issue/2026-12-09-业务逻辑与可拓展功能分析.md
[ref-cross-ws]: ../../iris-agent/misc/agent开发探讨.md

### 17.2 正文中的裸项目相对路径

模拟从左栏拖拽文档落入编辑器，或在正文、行内代码中直接书写的项目相对路径：

* POSIX 裸路径：.iris/default/misc/Markdown-渲染兼容性测试.md
* 带 `./` 前缀裸路径：.iris/default/misc/Markdown-渲染兼容性测试.md
* Windows 反斜杠裸路径：.iris\default\misc\Markdown-渲染兼容性测试.md
* 带锚点裸路径：.iris/default/misc/Markdown-渲染兼容性测试.md#17-0118-文件名与引用整理测试样例
* 行内代码与中文标点：参见 `.iris/default/misc/Markdown-渲染兼容性测试.md`、`.iris/default/issue/2026-12-09-业务逻辑与可拓展功能分析.md` 与 `.iris/default/issue/2026-12-09-手工测试.md`。
* 跨工作区裸路径：.iris/iris-agent/misc/agent开发探讨.md 与 .iris/private/misc/社交媒体运营指南.md
* 同伴目录裸路径（导入图片生成 `.assets/` 后生效）：.iris/default/misc/Markdown 渲染兼容性测试.assets/sample.png

### 17.3 HTML / SVG 属性与 CSS `url()` / `@import`

以下内联 HTML、SVG 与 `<style>` 块用于验证 `href`、`src`、`srcset`、`data`、`poster`、`xlink:href`、行内 `style` 以及 CSS `url()` / `@import` 的源码级定向改写：

<div class="iris-ref-test" style="background-image: url('./Markdown%20渲染兼容性测试.assets/bg.png')">
  <a href="./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md?from=html&amp;step=1#17-0118-文件名与引用整理测试样例">HTML href 自引用</a>
  <a href="../issue/2026-12-09-业务逻辑与可拓展功能分析.md">HTML href 待改名 issue</a>
  <img src="./Markdown%20渲染兼容性测试.assets/thumb.png" srcset="./Markdown%20渲染兼容性测试.assets/thumb.png 1x, ./Markdown%20渲染兼容性测试.assets/thumb@2x.png 2x" alt="HTML img src 与 srcset">
  <object data="./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md" type="text/markdown"></object>
  <video poster="./Markdown%20渲染兼容性测试.assets/poster.png"></video>
</div>

<svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
  <a href="./Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md"><use href="./Markdown%20渲染兼容性测试.assets/icons.svg#mark"></use></a>
  <image xlink:href="./Markdown%20渲染兼容性测试.assets/badge.png" width="16" height="16"></image>
</svg>

<style>
  @import "./Markdown%20渲染兼容性测试.assets/theme.css";
  /* CSS 注释中的 url('./Markdown%20渲染兼容性测试.md') 不应被改写 */
  .iris-ref-test { background: url("./Markdown%20渲染兼容性测试.assets/bg.png"); }
  .iris-ref-link { list-style-image: url('../issue/2026-12-09-业务逻辑与可拓展功能分析.md'); }
</style>

### 17.4 边界保护样例（整理时应保持原样）

以下形态属于负向边界，执行「整理文件名与引用」时**不应**出现在预览 diff 中，也不应被修改：

* 伪前缀后缀：.iris/default/misc/Markdown 渲染兼容性测试.md.backup 与 .iris/default/issue/2026-12-09-未命名.md.bak
* 本机绝对路径：`E:/projects/iris/.iris/default/misc/Markdown 渲染兼容性测试.md` 与 `C:/outside/external-doc.md`
* 外部 HTTP(S) URL 同名片段：[外部 URL 同名路径](https://example.com/.iris/default/issue/2026-12-09-未命名.md) 与 `https://example.com/.iris/default/misc/Markdown%20渲染兼容性测试.md`
* HTML 注释与 `<script>` 字符串中的相对路径：

<!-- <a href="./Markdown%20渲染兼容性测试.md">HTML 注释中的相对链接不应改写</a> -->
<script>const untouchedRef = "./Markdown%20渲染兼容性测试.md";</script>

* Frontmatter 元数据保护：本文档顶部的 `title`、`reflects`、`tags`、`status`（以及其他文档中的保留字段 `labels:`）在引用改写阶段均保持原样。

### 17.5 0.1.18 联调核对清单

* [ ] 直接打开「整理文件名与引用」预览：确认 17.1～17.3 中的自引用与 `2026-12-09-未命名.md` 引用均被准确检出且 diff 正确，17.4 边界保护项均未出现在 diff 中。
* [ ] 取消勾选 `2026-12-09-未命名.md` 或本文档：确认其余勾选行的目标文件名不变，受影响引用列表与引用计数实时重算。
* [ ] 附件与外部关联（第五节 + 第二节联动）：在文档头部资产面板导入 1 张图片、关联 1 个项目内文件（如 `../issue/2026-12-09-手工测试.md`）与 1 个项目外绝对路径文件，确认纸夹角标计数实时更新、`.assets/links.txt` 中项目内路径为相对本文档目录；随后执行整理，确认 `.assets/` 同步搬移且 `links.txt` / 同伴目录引用同步更新。
* [ ] 编辑器跟随与未保存保护：在本文档输入一段未保存文字后直接触发预览与应用，确认内容自动保存不丢失，改名后编辑器与左栏选中无缝跟随新路径。
* [ ] 活会话跳过：在本文档下打开一个未关闭的终端或 Iris Agent 会话后打开预览，确认本文档自动进入「跳过」区；关闭会话并点「刷新预览」后重新可勾选。
* [ ] 幂等与撤销：应用完成后再次刷新预览确认不再重复出现，并用 `git diff` 核对变更可干净回退。

