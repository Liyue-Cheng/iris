// Guard the layout-v2 invariant "one module knows the shape of .iris/":
// outside the allowlist below, no string or template literal may name an
// `.iris` path (`'.iris'`, `'.iris/...'`, `` `${x}/.iris/...` ``). Build and
// compare such paths through src/shared/layout.ts instead. Comments are not
// inspected — only literals that reach runtime.
import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = 'src';

// Each entry needs a reason; additions require code review.
const ALLOWED_FILES = new Map([
  ['src/shared/layout.ts', 'the layout module itself'],
  ['src/main/iris-templates.ts', 'agent-facing protocol prose (<iris-software> block)'],
  ['src/shared/i18n/resources.ts', 'user-facing messages that explain the layout'],
  ['src/main/logger.ts', '~/.iris machine home directory, not the project .iris/'],
  ['src/main/platform/paths.ts', '~/.iris machine home directory, not the project .iris/'],
]);

// Path-shaped only: a bare `.iris`, a value starting with `.iris/`, or an
// embedded `/.iris/` segment. `~/.iris` (the machine home dir) is not the
// project layout and is ignored.
const isIrisPath = (value) =>
  value === '.iris' || /^\.iris[/\\]/.test(value) || /(^|[^~])[/\\]\.iris([/\\]|$)/.test(value);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(abs);
  }
  return out;
}

const violations = [];
for (const abs of walk(ROOT)) {
  const rel = relative('.', abs).split(sep).join('/');
  if (ALLOWED_FILES.has(rel)) continue;
  const text = readFileSync(abs, 'utf8');
  if (!text.includes('.iris')) continue;
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const value = node.text;
      if (isIrisPath(value)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        violations.push(`${rel}:${line + 1}: ${JSON.stringify(value.length > 80 ? `${value.slice(0, 77)}...` : value)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (violations.length > 0) {
  console.error('`.iris` path literals outside src/shared/layout.ts (use the layout helpers):');
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log('layout literal check passed');
