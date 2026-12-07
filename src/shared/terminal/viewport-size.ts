/** A smaller xterm fit can be a transient panel measurement during mount. */
export function isUsableTerminalViewport(cols: number, rows: number): boolean {
  return Number.isSafeInteger(cols) && cols >= 20 && Number.isSafeInteger(rows) && rows >= 5;
}
