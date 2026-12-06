/**
 * The part of xterm's continuation state that SerializeAddon cannot express.
 *
 * Keep all private xterm access here. The headless and browser packages must be
 * upgraded together; the parser fingerprint and structural checks deliberately
 * fail closed when their internal contract changes. The ANSI screen is still
 * produced by SerializeAddon, and this state is applied only after its write
 * callback (and any replay framing), before resuming the original byte stream.
 */
const COMPATIBILITY = 'xterm-6.1.0-beta.256/2' as const;
const TRANSITION_FINGERPRINT = 3451417691;

type Charset = Record<string, string> | null;
type ModeValue = boolean | number | string | undefined;
interface AttributeState {
  fg: number;
  bg: number;
  extended: number;
  link?: { id?: string; uri: string };
  // Snapshot-local identity, assigned in traversal order rather than leaking
  // xterm's ephemeral numeric ID. Distinct OSC 8 links may share the same URI.
  linkGroup?: number;
}
interface BufferState {
  maxLength?: number;
  x: number;
  y: number;
  scrollTop: number;
  scrollBottom: number;
  tabs: Record<number, boolean>;
  savedX: number;
  // Relative to the source viewport, so omitted scrollback does not shift it.
  savedYOffset: number;
  savedAttrs: AttributeState;
  savedCharset: Charset;
  savedCharsets: Charset[];
  savedGlevel: number;
  savedOriginMode: boolean;
  savedWraparoundMode: boolean;
  screenRepair?: CellLineState[];
  lineRepairs?: { length: number; lines: { index: number; state: CellLineState }[] };
}

interface CellLineState {
  isWrapped: boolean;
  // Compact triples avoid hundreds of thousands of per-cell IPC objects in a
  // long retained history. Only combined strings and extended attrs are sparse.
  data: Uint32Array;
  combined: Record<number, string>;
  extended: Record<number, { value: number; link?: { id?: string; uri: string }; linkGroup?: number }>;
}

interface CaptureContext {
  links: Map<number, { group: number; link: NonNullable<AttributeState['link']> }>;
  extended: Map<string, CellLineState['extended'][number]>;
}

export interface XtermSnapshotState {
  compatibility: typeof COMPATIBILITY;
  cols: number;
  rows: number;
  activeBuffer: 'normal' | 'alternate';
  normal: BufferState;
  alternate: BufferState;
  attrs: AttributeState;
  charsets: Charset[];
  glevel: number;
  modes: Record<string, ModeValue>;
  decPrivateModes: Record<string, ModeValue>;
  mouseProtocol: string;
  mouseEncoding: string;
  isCursorHidden: boolean;
  isCursorInitialized: boolean;
  precedingJoinState: number;
}

interface InternalExtendedAttrs {
  ext: number;
  urlId: number;
  clone(): InternalExtendedAttrs;
}
interface InternalAttrs {
  fg: number;
  bg: number;
  extended: InternalExtendedAttrs;
}
interface InternalCell extends InternalAttrs { content: number; combinedData: string }
interface InternalLine {
  length: number;
  isWrapped: boolean;
  getWidth(index: number): number;
  hasContent(index: number): number;
  loadCell(index: number, cell: InternalCell): InternalCell;
  setCell(index: number, cell: InternalCell): void;
  resize(cols: number, fillCell: InternalCell): void;
}
interface InternalBuffer {
  x: number;
  y: number;
  ybase: number;
  ydisp: number;
  lines: { length: number; maxLength: number; get(index: number): InternalLine | undefined; push(line: InternalLine): void };
  clearAllMarkers(): void;
  getBlankLine(attrs: InternalAttrs): InternalLine;
  scrollTop: number;
  scrollBottom: number;
  tabs: Record<number, boolean>;
  savedX: number;
  savedY: number;
  savedCurAttrData: InternalAttrs;
  savedCharset: Record<string, string> | undefined;
  savedCharsets: (Record<string, string> | undefined)[];
  savedGlevel: number;
  savedOriginMode: boolean;
  savedWraparoundMode: boolean;
}
interface XtermCore {
  buffer: InternalBuffer;
  _bufferService: { cols: number; buffers: { normal: InternalBuffer; alt: InternalBuffer; _activeBuffer: InternalBuffer } };
  _inputHandler: {
    _curAttrData: InternalAttrs;
    _parser: { _transitions: { table: Uint16Array }; currentState: number; precedingJoinState: number };
  };
  _charsetService: {
    _charsets: (Record<string, string> | undefined)[];
    glevel: number;
    setgLevel(level: number): void;
  };
  _oscLinkService: {
    getLinkData(id: number): { id?: string; uri: string } | undefined;
    registerLink(data: { id?: string; uri: string }): number;
    addLineToLink(id: number, row: number): void;
  };
  coreService: {
    modes: Record<string, ModeValue>;
    decPrivateModes: Record<string, ModeValue>;
    isCursorHidden: boolean;
    isCursorInitialized: boolean;
  };
  mouseStateService: { activeProtocol: string; activeEncoding: string };
}
interface XtermInstance {
  cols: number;
  rows: number;
  buffer: { active: { type: 'normal' | 'alternate' } };
  refresh?: (start: number, end: number) => void;
  _core: XtermCore;
}

const validated = new WeakSet<object>();

function compatible(terminal: unknown): XtermInstance {
  const instance = terminal as XtermInstance;
  if (validated.has(instance)) return instance;
  const core = instance?._core;
  const table = core?._inputHandler?._parser?._transitions?.table;
  let fingerprint = 2166136261;
  if (table instanceof Uint16Array) {
    for (const value of table) fingerprint = Math.imul(fingerprint ^ value, 16777619) >>> 0;
  }
  if (
    fingerprint !== TRANSITION_FINGERPRINT ||
    !core?._bufferService?.buffers?.normal || !core?._bufferService?.buffers?.alt ||
    !Array.isArray(core._bufferService.buffers.normal.savedCharsets) ||
    !Array.isArray(core._bufferService.buffers.alt.savedCharsets) ||
    !Array.isArray(core._charsetService?._charsets) ||
    typeof core._charsetService.setgLevel !== 'function' ||
    typeof core._oscLinkService?.registerLink !== 'function' ||
    typeof core._oscLinkService?.addLineToLink !== 'function' ||
    typeof core._inputHandler._curAttrData?.extended?.ext !== 'number' ||
    typeof core._inputHandler._curAttrData?.extended?.clone !== 'function' ||
    typeof core._bufferService.buffers.normal.getBlankLine !== 'function' ||
    typeof core._bufferService.buffers.normal.lines.get(0)?.setCell !== 'function' ||
    typeof core._bufferService.buffers.normal.lines.get(0)?.resize !== 'function' ||
    core._bufferService.cols !== instance.cols ||
    !core._bufferService.buffers._activeBuffer ||
    typeof core.coreService?.decPrivateModes?.wraparound !== 'boolean' ||
    typeof core.mouseStateService?.activeEncoding !== 'string'
  ) {
    throw new Error(`Unsupported xterm snapshot internals; expected ${COMPATIBILITY}`);
  }
  validated.add(instance);
  return instance;
}

function copyCharsets(charsets: (Record<string, string> | undefined)[]): Charset[] {
  return charsets.map((charset) => charset ? { ...charset } : null);
}

function captureAttrs(attrs: InternalAttrs, core: XtermCore, capture: CaptureContext): AttributeState {
  const link = attrs.extended.urlId ? core._oscLinkService.getLinkData(attrs.extended.urlId) : undefined;
  // xterm's ext getter overlays hyperlink underlining on the underlying SGR
  // style. Preserve the underlying value so closing OSC 8 restores that style.
  const extended = attrs.extended.clone();
  extended.urlId = 0;
  let identity: { group: number; link: NonNullable<AttributeState['link']> } | undefined;
  if (link) {
    identity = capture.links.get(attrs.extended.urlId);
    if (identity === undefined) {
      identity = { group: capture.links.size, link: Object.freeze({ ...link }) };
      capture.links.set(attrs.extended.urlId, identity);
    }
  }
  return { fg: attrs.fg, bg: attrs.bg, extended: extended.ext, ...(identity ? { link: identity.link, linkGroup: identity.group } : {}) };
}

function captureExtendedAttrs(attrs: InternalAttrs, core: XtermCore, capture: CaptureContext): CellLineState['extended'][number] {
  const state = captureAttrs(attrs, core, capture);
  const key = `${state.linkGroup ?? 'none'}:${state.extended}`;
  let record = capture.extended.get(key);
  if (!record) {
    record = Object.freeze({ value: state.extended, ...(state.link ? { link: state.link, linkGroup: state.linkGroup! } : {}) });
    capture.extended.set(key, record);
  }
  // Structured clone preserves shared references. Long OSC 8 ranges therefore
  // carry one immutable metadata record per attribute/group, not per cell.
  return record;
}

function captureScreenRepair(buffer: InternalBuffer, core: XtermCore, rows: number, scrollback: number, capture: CaptureContext): Pick<BufferState, 'screenRepair' | 'lineRepairs'> {
  const start = Math.max(0, buffer.lines.length - rows - scrollback);
  let fullRepair = false;
  const repairRows = new Set<number>();
  const emptyExtended = core._inputHandler._curAttrData.extended.clone();
  emptyExtended.ext = 0;
  emptyExtended.urlId = 0;
  const scratch: InternalCell = { content: 0, combinedData: '', fg: 0, bg: 0, extended: emptyExtended };
  for (let row = start; row < buffer.lines.length; row++) {
    const line = buffer.lines.get(row)!;
    // The ANSI serializer reconstructs soft wraps with printable padding and
    // assumes default empty cells. Erasure, insertion and hyperlinks can make
    // those assumptions false; preserve the exact bounded cells in that case.
    // CircularList.get(-1) can alias a live slot; the retained first row has
    // no predecessor and must never be classified using that wrapped index.
    const previous = row > start ? buffer.lines.get(row - 1) : undefined;
    if (line.isWrapped && previous && !previous.hasContent(previous.length - 1) && previous.getWidth(previous.length - 1) !== 0) fullRepair = true;
    if (line.length !== core._bufferService.cols) repairRows.add(row);
    for (let col = 0; col < line.length; col++) {
      if (line.getWidth(col) === 0 && line.hasContent(col)) fullRepair = true;
      scratch.combinedData = '';
      scratch.extended = emptyExtended;
      const cell = line.loadCell(col, scratch);
      if (cell.extended.urlId || (!line.hasContent(col) && (cell.fg || cell.bg || cell.extended.ext))) {
        repairRows.add(row);
      }
    }
  }
  if (!fullRepair && repairRows.size === 0) return {};
  // BCE can color otherwise-default viewport blanks while ANSI is replayed.
  // Repair the viewport together; history retains only its affected rows.
  for (let row = Math.max(start, buffer.lines.length - rows); row < buffer.lines.length; row++) repairRows.add(row);
  // These cases can also change the positions of subsequent soft-wrapped
  // rows, so patching only one cell/row is insufficient. Retain the bounded
  // buffer instead of treating lossy ANSI as the source of truth.
  const result: { index: number; state: CellLineState }[] = [];
  for (let row = start; row < buffer.lines.length; row++) {
    if (!fullRepair && !repairRows.has(row)) continue;
    const line = buffer.lines.get(row)!;
    const width = line.length;
    const data = new Uint32Array(width * 3);
    const combined: CellLineState['combined'] = {};
    const attributes: CellLineState['extended'] = {};
    for (let col = 0; col < width; col++) {
      scratch.combinedData = '';
      scratch.extended = emptyExtended;
      const cell = line.loadCell(col, scratch);
      data.set([cell.content, cell.fg, cell.bg], col * 3);
      if (cell.combinedData) combined[col] = cell.combinedData;
      if (cell.extended.ext || cell.extended.urlId) {
        attributes[col] = captureExtendedAttrs(cell, core, capture);
      }
    }
    result.push({ index: row - start, state: { isWrapped: line.isWrapped, data, combined, extended: attributes } });
  }
  return fullRepair ? { screenRepair: result.map(row => row.state) }
    : { lineRepairs: { length: buffer.lines.length - start, lines: result } };
}

function captureBuffer(buffer: InternalBuffer, core: XtermCore, rows: number, scrollback: number, capture: CaptureContext): BufferState {
  const repair = captureScreenRepair(buffer, core, rows, scrollback, capture);
  return {
    ...(buffer === core._bufferService.buffers.alt ? { maxLength: buffer.lines.maxLength } : {}),
    x: buffer.x,
    y: buffer.y,
    scrollTop: buffer.scrollTop,
    scrollBottom: buffer.scrollBottom,
    tabs: { ...buffer.tabs },
    savedX: buffer.savedX,
    savedYOffset: buffer.savedY - buffer.ybase,
    savedAttrs: captureAttrs(buffer.savedCurAttrData, core, capture),
    savedCharset: buffer.savedCharset ? { ...buffer.savedCharset } : null,
    savedCharsets: copyCharsets(buffer.savedCharsets),
    savedGlevel: buffer.savedGlevel,
    savedOriginMode: buffer.savedOriginMode,
    savedWraparoundMode: buffer.savedWraparoundMode,
    ...repair,
  };
}

export function captureXtermSnapshotState(terminal: unknown, scrollback = Number.POSITIVE_INFINITY): XtermSnapshotState {
  const instance = compatible(terminal);
  const core = instance._core;
  // Replay framing owns synchronized output, which is a temporary display lock.
  const { synchronizedOutput: _synchronizedOutput, ...decPrivateModes } = core.coreService.decPrivateModes;
  const capture: CaptureContext = { links: new Map(), extended: new Map() };
  return {
    compatibility: COMPATIBILITY,
    cols: instance.cols,
    rows: instance.rows,
    activeBuffer: instance.buffer.active.type,
    normal: captureBuffer(core._bufferService.buffers.normal, core, instance.rows, scrollback, capture),
    alternate: captureBuffer(core._bufferService.buffers.alt, core, instance.rows, 0, capture),
    attrs: captureAttrs(core._inputHandler._curAttrData, core, capture),
    charsets: copyCharsets(core._charsetService._charsets),
    glevel: core._charsetService.glevel,
    modes: { ...core.coreService.modes },
    decPrivateModes,
    mouseProtocol: core.mouseStateService.activeProtocol,
    mouseEncoding: core.mouseStateService.activeEncoding,
    isCursorHidden: core.coreService.isCursorHidden,
    isCursorInitialized: core.coreService.isCursorInitialized,
    precedingJoinState: core._inputHandler._parser.precedingJoinState,
  };
}

function restoreAttrs(attrs: InternalAttrs, state: AttributeState, core: XtermCore, links: Map<number, number>): void {
  attrs.fg = state.fg;
  attrs.bg = state.bg;
  attrs.extended.ext = state.extended;
  attrs.extended.urlId = 0;
  if (state.link) {
    let id = state.linkGroup === undefined ? undefined : links.get(state.linkGroup);
    if (id === undefined) {
      id = core._oscLinkService.registerLink(state.link);
      if (state.linkGroup !== undefined) links.set(state.linkGroup, id);
    } else {
      const buffer = core._bufferService.buffers._activeBuffer;
      core._oscLinkService.addLineToLink(id, buffer.ybase + buffer.y);
    }
    attrs.extended.urlId = id;
  }
}

function restoreScreenRepair(buffer: InternalBuffer, repair: NonNullable<BufferState['lineRepairs']>, core: XtermCore, rows: number, links: Map<number, number>): void {
  while (buffer.lines.length < repair.length) buffer.lines.push(buffer.getBlankLine(core._inputHandler._curAttrData));
  buffer.lines.length = repair.length;
  buffer.ybase = Math.max(0, buffer.lines.length - rows);
  buffer.ydisp = buffer.ybase;
  for (const { index: row, state: source } of repair.lines) {
    const target = buffer.lines.get(row)!;
    target.resize(source.data.length / 3, { content: 1 << 22, combinedData: '', fg: 0, bg: 0, extended: core._inputHandler._curAttrData.extended.clone() });
    target.isWrapped = source.isWrapped;
    for (let col = 0; col < source.data.length / 3; col++) {
      const extended = source.extended[col];
      const cell = {
        content: source.data[col * 3]!,
        combinedData: source.combined[col] ?? '',
        fg: 0,
        bg: 0,
        extended: core._inputHandler._curAttrData.extended.clone(),
      };
      // OSC link ownership is tied to a buffer line. Register while this exact
      // buffer/line is active, including links in the inactive normal screen.
      const active = core._bufferService.buffers._activeBuffer;
      const cursorY = buffer.y;
      core._bufferService.buffers._activeBuffer = buffer;
      buffer.y = row - buffer.ybase;
      try { restoreAttrs(cell, {
        fg: source.data[col * 3 + 1]!,
        bg: source.data[col * 3 + 2]!,
        extended: extended?.value ?? 0,
        ...(extended?.link ? { link: extended.link } : {}),
        ...(extended?.linkGroup !== undefined ? { linkGroup: extended.linkGroup } : {}),
      }, core, links); } finally {
        core._bufferService.buffers._activeBuffer = active;
        buffer.y = cursorY;
      }
      target.setCell(col, cell);
    }
  }
}

function restoreBuffer(buffer: InternalBuffer, state: BufferState, core: XtermCore, rows: number, links: Map<number, number>): void {
  // xterm does not shrink the capacity of an uninitialized alternate buffer
  // when the browser's initial 80x24 terminal is fitted to a smaller viewport.
  // Match the authoritative capacity before alternate output begins scrolling.
  if (state.maxLength !== undefined) buffer.lines.maxLength = state.maxLength;
  buffer.x = state.x; // x === cols is xterm's pending-wrap state; do not clamp it.
  buffer.y = state.y;
  if (state.screenRepair) restoreScreenRepair(buffer, {
    length: state.screenRepair.length, lines: state.screenRepair.map((line, index) => ({ index, state: line })),
  }, core, rows, links);
  else if (state.lineRepairs) restoreScreenRepair(buffer, state.lineRepairs, core, rows, links);
  buffer.scrollTop = state.scrollTop;
  buffer.scrollBottom = state.scrollBottom;
  buffer.tabs = { ...state.tabs };
  buffer.savedX = state.savedX;
  buffer.savedY = Math.max(0, buffer.ybase + state.savedYOffset);
  restoreAttrs(buffer.savedCurAttrData, state.savedAttrs, core, links);
  buffer.savedCharset = state.savedCharset ? { ...state.savedCharset } : undefined;
  // Preserve the array length: ESC 8 restores only the slots that ESC 7 saved.
  buffer.savedCharsets = state.savedCharsets.map((charset) => charset ? { ...charset } : undefined);
  buffer.savedGlevel = state.savedGlevel;
  buffer.savedOriginMode = state.savedOriginMode;
  buffer.savedWraparoundMode = state.savedWraparoundMode;
}

export function applyXtermSnapshotState(terminal: unknown, state: XtermSnapshotState, options: { preserveInitializedCursor?: boolean } = {}): void {
  const instance = compatible(terminal);
  if (
    state.compatibility !== COMPATIBILITY || state.cols !== instance.cols || state.rows !== instance.rows ||
    state.activeBuffer !== instance.buffer.active.type
  ) {
    throw new Error('Xterm snapshot continuation does not match the restored screen');
  }
  const core = instance._core;
  // Clear stale link markers in both buffers before registering any repairs;
  // otherwise restoring the second buffer can invalidate the first's links.
  if (state.normal.screenRepair || state.normal.lineRepairs) core._bufferService.buffers.normal.clearAllMarkers();
  if (state.alternate.screenRepair || state.alternate.lineRepairs) core._bufferService.buffers.alt.clearAllMarkers();
  const links = new Map<number, number>();
  restoreBuffer(core._bufferService.buffers.normal, state.normal, core, instance.rows, links);
  restoreBuffer(core._bufferService.buffers.alt, state.alternate, core, instance.rows, links);
  restoreAttrs(core._inputHandler._curAttrData, state.attrs, core, links);
  core._charsetService._charsets = state.charsets.map((charset) => charset ? { ...charset } : undefined);
  core._charsetService.setgLevel(state.glevel);
  Object.assign(core.coreService.modes, state.modes);
  Object.assign(core.coreService.decPrivateModes, state.decPrivateModes);
  core.coreService.isCursorHidden = state.isCursorHidden;
  core.coreService.isCursorInitialized = state.isCursorInitialized ||
    (options.preserveInitializedCursor === true && core.coreService.isCursorInitialized);
  core.mouseStateService.activeProtocol = state.mouseProtocol;
  core.mouseStateService.activeEncoding = state.mouseEncoding;
  core._inputHandler._parser.precedingJoinState = state.precedingJoinState;
  instance.refresh?.(0, instance.rows - 1);
}

export function xtermTransitionTable(terminal: unknown): Uint16Array {
  return compatible(terminal)._core._inputHandler._parser._transitions.table;
}

export function xtermParserState(terminal: unknown): number {
  return compatible(terminal)._core._inputHandler._parser.currentState;
}

/** ANSI-only callers get a correct visible cursor; exact continuation uses the state above. */
export function xtermSnapshotAnsiSuffix(terminal: unknown): string {
  const instance = compatible(terminal);
  const core = instance._core;
  const buffer = core.buffer;
  const origin = core.coreService.decPrivateModes.origin;
  const cursorRow = buffer.y - (origin ? buffer.scrollTop : 0) + 1;
  let ansi = '\x1b[?1006l\x1b[?1016l';
  if (core.mouseStateService.activeEncoding === 'SGR') ansi += '\x1b[?1006h';
  if (core.mouseStateService.activeEncoding === 'SGR_PIXELS') ansi += '\x1b[?1016h';
  ansi += core.coreService.isCursorHidden ? '\x1b[?25l' : '\x1b[?25h';
  // SerializeAddon emits DECSTBM after its own cursor movement. DECSTBM homes
  // the cursor, so restore it last, accounting for origin-relative addressing.
  ansi += `\x1b[${cursorRow};${Math.min(buffer.x, instance.cols - 1) + 1}H`;
  return ansi;
}
