---
title: CRLF 文档内联 style 块引用改写偏移错位
status: Done
---
## 问题描述

在包含 `CRLF`（`\r\n`）换行的 Markdown 或 HTML/SVG 文档中，使用「整理文件名与引用」改写 `<style>` 标签内的多行 CSS 引用（`url()` / `@import`）时，源码替换区间会发生逐行前移错位，破坏 `<style>` 内容。

## 复现方式

在当前工作区中，[Markdown 渲染兼容性测试.md](../misc/Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md) 采用 `CRLF` 换行，其第 17.3 节包含多行 `<style>` 块。使用 [filename-references.ts](../../../src/main/filename-references.ts) 的 `rewriteFilenameReferences` 对其执行改写（模拟 `Markdown 渲染兼容性测试.md` / `.assets` 与 `2026-12-09-未命名.md` 重命名）时，实测结果如下：

* `<style>` 第 2 行（`@import`）：原串被错切为 `"./Markdown%20渲染兼容性测试.assets/theme.cs`（前移 1 字符）
* `<style>` 第 4 行（`background: url(...)`）：原串被错切为 `l("./Markdown%20渲染兼容性测试.assets/bg.`（前移 3 字符）
* `<style>` 第 5 行（`list-style-image: url(...)`）：原串被错切为 `rl('../issue/2026-12-09-未命`（前移 4 字符）

同一文档中 `CRLF` 下的 Markdown 链接、裸路径、HTML 属性（`href`/`src`/`srcset`/`data`/`poster`/行内 `style`）和 SVG 属性（`href`/`xlink:href`）偏移均正常，仅 `<style>` 标签体内每经过一个 `\r\n` 就多偏移 1 个字符。

## 根因定位

在 [filename-references.ts](../../../src/main/filename-references.ts#L151-L157) 中：

```ts
if (node.tagName === 'style') {
  for (const child of node.childNodes) {
    if (child.nodeName === '#text' && 'value' in child && child.sourceCodeLocation) {
      css(child.value, offset + child.sourceCodeLocation.startOffset);
    }
  }
}
```

`parse5` 按 HTML5 规范将 `child.value` 中的 `\r\n` 归一化为 `\n`，而 `child.sourceCodeLocation` 与外层 `raw` 保持原始字节/字符偏移。将归一化后的 `child.value` 传给 `postcss` 解析后，计算出的偏移与 `raw` 中含 `\r\n` 的源码位置不一致（每多一行 `\r\n` 少计 1 个字符）。

对比同文件第 137–139 行处理行内 `style` 属性时的做法：该处已经改为传入 `raw.slice(from, to)` 以避免规范化导致偏移漂移。

## 修复思路

1. 在 [filename-references.ts](../../../src/main/filename-references.ts#L151-L157) 中，将 `<style>` 文本节点改为从 `raw` 切片传给 `css()`：
   ```ts
   const start = offset + child.sourceCodeLocation.startOffset;
   const end = offset + child.sourceCodeLocation.endOffset;
   css(raw.slice(start, end), start);
   ```
2. 顺带复查同文件中其余 `parse5` / `micromark` / `postcss` 偏移计算路径，确认在 `CRLF`（及混合换行）输入下均基于原始 `raw` 切片而非归一化文本。
3. 在 [filename-maintenance.test.ts](../../../src/main/filename-maintenance.test.ts) 中补充 `CRLF` 文档下 HTML 与 Markdown 内联 `<style>` 多行 `@import` / `url()` 改写回归测试。

## 待确认与验收项

* [x] 修复 `<style>` 节点传参并复查其他偏移计算路径
* [x] 补充 `CRLF` 多行 `<style>` 引用改写单元测试并通过 `npm test`
* [ ] 在应用中对 [Markdown 渲染兼容性测试.md](../misc/Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md) 打开「整理文件名与引用」预览，确认第 17.3 节 `<style>` 块 diff 无错位

## 修复计划（2026-12-09）

1. 将 `<style>` 文本节点的 CSS 输入改为原始文档切片，保持解析偏移与替换区间一致。
2. 复查其他解析路径，补充 Markdown、HTML、SVG 的 CRLF 与混合换行回归测试。
3. 运行针对性测试与完整 `npm test`，记录结果并保留应用预览验收项。

## 实现与验证（2026-12-09）

### 实现结果

* `<style>` 文本节点使用 `sourceCodeLocation` 定位，再从原始 `raw` 截取 CSS；不再将 parse5 归一化换行后的 `child.value` 用于偏移计算。
* 复查发现 PostCSS 也可能从 `decl.value` / `rule.params` 中移除注释，导致后续引用偏移。现优先使用 `decl.raws.value.raw` / `rule.raws.params.raw`，保留注释和换行的源码长度；新增用例覆盖多行注释后的 `url()`，并验证注释中的同名路径保持不变。
* Markdown 通过原始 frontmatter 长度与 micromark token 偏移定位；HTML 属性与 `srcset` 使用原始属性范围，行内 `style` 使用原始切片；裸路径和关联清单使用原始字符串位置。针对 LF、CRLF、混合换行的补充脚本验证均通过，未在这些测试路径中发现其他换行偏移问题。

### 已执行验证

* 新增 12 项回归用例：Markdown / HTML / SVG / 独立 CSS × LF / CRLF / 混合换行，覆盖字符串与 `url()` 形式的 `@import`、跨行 `url()`、多行注释、查询与锚点、Unicode 前文和 Markdown frontmatter。逐项校验完整输出、引用原串及起止区间。
* 修复前，Markdown / HTML / SVG 的 CRLF 与混合换行 6 项用例失败，LF 与独立 CSS 正常；加入属性值内多行注释后，12 项均复现 PostCSS 注释归一化造成的错位。修复后全部通过。
* `npm test -- src/main/filename-maintenance.test.ts`：34 项通过。
* `npm test`：193 个测试文件通过，1697 项通过、1 项跳过。
* `npm run typecheck`：通过，包括 TypeScript、异步边界、action scope 与布局检查。
* 只读载入真实 [Markdown 渲染兼容性测试.md](../misc/Markdown-%E6%B8%B2%E6%9F%93%E5%85%BC%E5%AE%B9%E6%80%A7%E6%B5%8B%E8%AF%95.md)，在内存中模拟重命名：第 17.3 节的三个 CSS 引用均精确改写，完整 `<style>` 块与预期一致，CRLF 数量不变。未改写该测试文档或实际执行文件改名。

代码与自动验证已完成，状态转为 `In Review`。应用内「整理文件名与引用」预览尚未执行，上方对应验收任务保持未勾选。
