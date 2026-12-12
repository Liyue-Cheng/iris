/**
 * Action scope check (issue 2026-12-02 新建文档扫描不到的潜在问题, follow-up
 * finding 2 / plan B.3).
 *
 * An action must capture the project it acts on BEFORE its first await and
 * carry that scope along. Reading the window's current project after an await
 * silently re-targets the rest of the action at whatever project is open by
 * then — the bug class the audit reproduced (a move started in project A
 * previewed and dispatched in project B).
 *
 * Rule: in the action modules below, inside one function body, an `await`
 * followed (later in the same body, not in a nested function) by a read of
 * the current project — `projectScopeState.get()`, `projectStore.get().scope`,
 * `projectStore.actionScope()` — is an error. Comparing a captured scope with
 * the current one (`sameProjectScope(scope, projectScopeState.get())`,
 * `projectStore.isActionCurrent(scope)`) is the intended pattern and allowed.
 * A deliberate exception carries `// action-scope: <reason>` on the line above.
 */
import ts from 'typescript';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve('.');
const FILES = [
  ...readdirSync(join(ROOT, 'src/renderer/lib'))
    .filter((name) => name.endsWith('-actions.ts'))
    .map((name) => join('src/renderer/lib', name)),
  'src/renderer/components/doc/CreateDocDialog.tsx',
  'src/renderer/components/lens/QuickAccessSection.tsx',
];

const CURRENT_SCOPE_READS = [
  /^projectScopeState\.get\(\)$/,
  /^projectStore\.get\(\)\.scope$/,
  /^projectStore\.actionScope\(\)$/,
];

function isScopeRead(node, source) {
  const text = node.getText(source).replace(/\s+/g, '');
  return CURRENT_SCOPE_READS.some((pattern) => pattern.test(text));
}

/** A read used only to compare against a captured scope is fine. */
function isComparison(node) {
  const call = node.parent;
  if (!call || !ts.isCallExpression(call)) return false;
  const callee = call.expression.getText();
  return callee === 'sameProjectScope' && call.arguments.length === 2;
}

function hasWaiver(node, source) {
  const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
  if (line === 0) return false;
  const previous = source.text.split(/\r?\n/)[line - 1] ?? '';
  return /\/\/\s*action-scope:\s*\S/.test(previous);
}

const failures = [];

for (const file of FILES) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

  /** Walk one function body; nested functions get their own walk. */
  const checkBody = (body) => {
    let awaited = false;
    const visit = (node) => {
      if (node !== body && ts.isFunctionLike(node)) {
        checkFunction(node);
        return;
      }
      // Children first for awaits inside an expression (`await x(scopeRead)`
      // evaluates its operand before suspending).
      if (ts.isAwaitExpression(node)) {
        ts.forEachChild(node, visit);
        awaited = true;
        return;
      }
      if (awaited && (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) && isScopeRead(node, source)) {
        if (!isComparison(node) && !hasWaiver(node, source)) {
          const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
          failures.push(`${file}:${line + 1}:${character + 1} reads the current project after an await: ${node.getText(source)}`);
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
  };

  const checkFunction = (fn) => {
    if (fn.body) checkBody(fn.body);
  };

  const walk = (node) => {
    if (ts.isFunctionLike(node)) {
      checkFunction(node);
      return;
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
}

if (failures.length > 0) {
  console.error('Action scope check failed:');
  for (const failure of failures) console.error(failure);
  process.exit(1);
}
console.log('action scope check passed');
