# Milkdown / Crepe API 参考（本地速查）

来源：本机已装版本的 `.d.ts` 类型定义（`node_modules/@milkdown/crepe`、`@milkdown/core`、
`@milkdown/plugin-listener`）。这是**精确到当前安装版本**的权威清单——官网 milkdown.dev
是前端渲染页，直接抓正文抓不到，类型定义才是真相。

> Iris 从 `editorViewCtx` 获取 ProseMirror 的 `EditorView`，使用它的文档坐标和
> 实际滚动容器恢复阅读位置。第 6 节说明了如何处理重新排版和外部改稿。

---

## 1. Crepe 类（`@milkdown/crepe`）

`Crepe extends CrepeBuilder`，方法都在 builder 上。

```ts
class CrepeBuilder {
  constructor(config?: { root?: Node | string | null; defaultValue?: DefaultValue });

  create:  () => Promise<Editor>;   // 异步挂载，resolve 后 DOM 才就绪
  destroy: () => Promise<Editor>;

  get editor(): Editor;             // ← 底层 Milkdown Editor，一切 ctx 入口
  get readonly(): boolean;
  setReadonly: (value: boolean) => this;

  getMarkdown: () => string;        // 当前内容序列化为 markdown
  on: (fn: (api: ListenerManager) => void) => this;  // 注册事件监听

  addFeature: (feature, config?) => CrepeBuilder;
}

class Crepe extends CrepeBuilder {
  static Feature: typeof CrepeFeature;   // 见 §5
  constructor(config?: {
    root?: Node | string | null;
    defaultValue?: DefaultValue;
    features?: Partial<Record<CrepeFeature, boolean>>;
    featureConfigs?: CrepeFeatureConfig;
  });
}
```

构造 + 挂载：

```ts
const crepe = new Crepe({ root: el, defaultValue: body, features: { ... } });
await crepe.create();          // 必须 await，之后 DOM/view 才存在
// ...
await crepe.destroy();         // 卸载
```

---

## 2. Editor 类（`@milkdown/core` → 经 `@milkdown/kit/core` 转出）

`crepe.editor` 返回它。`action` 是同步取 ctx 的口子。

```ts
enum EditorStatus { Idle, OnCreate, Created, OnDestroy, Destroyed }

class Editor {
  get ctx(): Ctx;
  get status(): EditorStatus;
  readonly onStatusChange: (onChange: (s: EditorStatus) => void) => this;
  readonly create:  () => Promise<Editor>;
  readonly destroy: (clearPlugins?: boolean) => Promise<Editor>;
  readonly action:  <T>(action: (ctx: Ctx) => T) => T;   // ← 同步访问 ctx
  readonly use:     (plugins) => this;
  readonly config:  (configure: (ctx: Ctx) => void) => this;
  readonly remove / removeConfig: ...;
}
```

---

## 3. 核心 Ctx 键（`@milkdown/core/internal-plugin/atoms`，从 `@milkdown/kit/core` 导入）

```ts
const editorViewCtx:  SliceType<EditorView>;    // ProseMirror EditorView
const editorStateCtx: SliceType<EditorState>;   // ProseMirror EditorState
const rootCtx:        SliceType<RootType>;       // 挂载根
const parserCtx:      SliceType<Parser>;         // markdown → ProseMirror doc
const serializerCtx:  SliceType<Serializer>;     // ProseMirror doc → markdown
```

### 拿 ProseMirror EditorView（本仓库滚动记忆要用的就是这个）

```ts
import { editorViewCtx } from '@milkdown/kit/core';

const view = crepe.editor.action((ctx) => ctx.get(editorViewCtx));
// view.dom        → contentEditable 的 .ProseMirror 元素
// view.state      → EditorState
// view.dispatch() → 派发 transaction
// view.coordsAtPos(pos) → 坐标，可用于精确定位
```

### 手写 getMarkdown（Crepe 已封装 `getMarkdown()`，这里给原理）

```ts
import { editorViewCtx, serializerCtx } from '@milkdown/kit/core';

const md = editor.action((ctx) => {
  const view = ctx.get(editorViewCtx);
  const serializer = ctx.get(serializerCtx);
  return serializer(view.state.doc);
});
```

---

## 4. 事件监听 ListenerManager（`@milkdown/plugin-listener`，经 `crepe.on()`）

```ts
crepe.on((listener) => {
  listener.markdownUpdated((ctx, markdown, prevMarkdown) => { /* 内容变更 */ });
  listener.mounted((ctx) => { /* 挂载完成 */ });
  listener.updated((ctx, doc, prevDoc) => { /* doc 变更（ProseMirror 节点） */ });
  listener.selectionUpdated((ctx, sel, prevSel) => { /* 选区变更 */ });
  listener.focus((ctx) => {});
  listener.blur((ctx) => {});
  listener.beforeMount((ctx) => {});
  listener.destroy((ctx) => {});
});
```

全部事件：`beforeMount` · `mounted` · `updated` · `markdownUpdated` ·
`selectionUpdated` · `focus` · `blur` · `destroy`。

---

## 5. Crepe.Feature 枚举

`Crepe.Feature.*`（传给 `features: { [Feature]: boolean }`）：
`CodeMirror` · `ListItem` · `LinkTooltip` · `Cursor` · `ImageBlock` ·
`BlockEdit` · `Placeholder` · `Toolbar` · `Table` · `Latex` · `Diff` · `AI`
（以本机 `@milkdown/crepe/lib/types/feature/index.d.ts` 为准）。

---

## 6. Iris 如何恢复阅读位置

Crepe 创建后通过 `editorViewCtx` 取得 ProseMirror 的 `EditorView`。富文本适配器使用
`posAtCoords` 读取靠近视口上沿的文档位置，使用 `coordsAtPos` 测量该位置换行后的高度。
图片等独立渲染的块使用块的边界和块内可见比例。富文本的滚动容器是 `.crepe-host`，
源码的滚动容器是 CodeMirror 的 `view.scrollDOM`。[编辑器适配器](../src/renderer/lib/reading-adapters.ts)

视图可测时采样，组件卸载时使用最后一次有效样本。相同内容直接恢复模型位置；
有改动时，只有原文及上下文在新旧版本均可唯一定位才恢复，其他情况回文首。
项目、文档路径和显示模式决定缓存归属。[锚点解析](../src/renderer/lib/reading-position.ts)

在同一正文面板切换 Markdown 文档或源码时，Iris 保留上一幅正文并禁用交互。新编辑器在最终尺寸下排版，
确认目标位置后才显示。CodeMirror 需要先排出远端目标行。明确的片段跳转由片段处理完成后显示，
折叠的正文面板则等到有可用高度再开始定位。[正文切换](../src/renderer/components/doc/DocView.tsx)

首轮定位后，Iris 在最多一秒的校正期内按实际距离处理迟到的排版。如目标在期限内始终无法显示，
优先尝试独立块的起点，再尝试文首。源码连首行也无法排出时，正文面板显示读取错误。
用户滚动、编辑或明确跳转后立即结束校正。异步排版产生的临时像素值不会覆盖已保存的目标。
[视口生命周期](../src/renderer/lib/scroll-memory.ts)
