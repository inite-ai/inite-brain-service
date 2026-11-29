/**
 * Shared source reading for the architecture gates (#999): the src/ file
 * list, the runtime import edges, the SurrealQL text a file carries in its
 * string and template literals, and the shrink-only golden comparison.
 *
 * Everything here reads the TypeScript AST, not raw text, so a comment that
 * quotes `CREATE knowledge_fact` or `userId IS NONE` never counts, and an
 * `import type` (erased at compile time) never makes an edge.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import * as ts from 'typescript';

export const ROOT = resolve(__dirname, '..');
export const SRC = join(ROOT, 'src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return path.endsWith('.ts') && !path.endsWith('.d.ts') ? [path] : [];
  });
}

/** Absolute paths of every production .ts file under src/ (specs excluded). */
export const SRC_FILES: readonly string[] = walk(SRC)
  .filter((f) => !/\.(unit|socket|e2e|real-e2e)-spec\.ts$/.test(f))
  .sort();

/** Repo-relative, forward-slashed: `src/facts/facts.service.ts`. */
export const repoPath = (abs: string): string => relative(ROOT, abs).replace(/\\/g, '/');

const parsed = new Map<string, ts.SourceFile>();
export function sourceOf(abs: string): ts.SourceFile {
  let sf = parsed.get(abs);
  if (!sf) {
    sf = ts.createSourceFile(abs, readFileSync(abs, 'utf8'), ts.ScriptTarget.Latest, true);
    parsed.set(abs, sf);
  }
  return sf;
}

const FILE_SET = new Set(walk(SRC));

export function resolveSpecifier(from: string, spec: string): string | undefined {
  if (!spec.startsWith('.')) return undefined;
  const base = resolve(dirname(from), spec.replace(/\.js$/, ''));
  return [`${base}.ts`, join(base, 'index.ts')].find((c) => FILE_SET.has(c));
}

/** True when the declaration leaves nothing behind in the emitted JS. */
export function erased(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false; // `import './x'` runs x
    if (clause.isTypeOnly) return true;
    const bindings = clause.namedBindings;
    return (
      !clause.name &&
      !!bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 &&
      bindings.elements.every((e) => e.isTypeOnly)
    );
  }
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  return (
    !!clause &&
    ts.isNamedExports(clause) &&
    clause.elements.length > 0 &&
    clause.elements.every((e) => e.isTypeOnly)
  );
}

/** Absolute paths of the src/ files `file` imports at runtime. */
export function runtimeImports(file: string): string[] {
  const out: string[] = [];
  for (const node of sourceOf(file).statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    const spec = node.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec) || erased(node)) continue;
    const target = resolveSpecifier(file, spec.text);
    if (target) out.push(target);
  }
  return out;
}

export interface Literal {
  /** The literal's text; each `${…}` of a template becomes `${}`. */
  text: string;
  /** 1-based line of the literal's start. */
  line: number;
}

/**
 * Every string and template literal in the file, templates joined across
 * their substitutions so a statement split by `${…}` still reads as one.
 * Import specifiers are skipped.
 */
export function literalsOf(abs: string): Literal[] {
  const sf = sourceOf(abs);
  const out: Literal[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      out.push({ text: node.text, line: lineOf(node) });
      return;
    }
    if (ts.isTemplateExpression(node)) {
      const text = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('${}');
      out.push({ text, line: lineOf(node) });
      // Substitutions can hold nested literals of their own.
      for (const span of node.templateSpans) visit(span.expression);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Top-level src/ directory of a repo path (`src/facts/x.ts` → `facts`), or null for a root file. */
export function topDir(repoRel: string): string | null {
  const parts = repoRel.split('/');
  return parts.length > 2 ? parts[1]! : null;
}

export type CountGolden = Record<string, number>;

export const GOLDEN_DIR = join(ROOT, 'test', 'golden');

/**
 * `ARCH_GOLDEN_UPDATE=1 pnpm test -- <spec>` rewrites the golden from the
 * tree. Only for a shrink (the gate tells you to), or for growth a
 * maintainer has approved in the PR.
 */
const UPDATE = process.env.ARCH_GOLDEN_UPDATE === '1';

export function readGolden<T>(name: string, current: T): T {
  const path = join(GOLDEN_DIR, name);
  if (UPDATE) {
    writeFileSync(path, `${JSON.stringify(current, null, 2)}\n`);
    return current;
  }
  if (!existsSync(path)) throw new Error(`test/golden/${name} is missing`);
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export interface ShrinkOnlyDiff {
  /** Keys new to the tree, or counts that went up: the contributor's change to undo. */
  grown: string[];
  /** Keys gone from the tree, or counts that went down: the golden to tighten. */
  shrunk: string[];
}

/** Compare a key → count map from the tree with its golden. */
export function diffCounts(current: CountGolden, golden: CountGolden): ShrinkOnlyDiff {
  const grown: string[] = [];
  const shrunk: string[] = [];
  for (const key of Object.keys(current).sort()) {
    const now = current[key]!;
    const was = golden[key] ?? 0;
    if (now > was) grown.push(was === 0 ? `${key} (new: ${now})` : `${key} (${was} → ${now})`);
  }
  for (const key of Object.keys(golden).sort()) {
    const now = current[key] ?? 0;
    const was = golden[key]!;
    if (now < was) shrunk.push(now === 0 ? `${key} (gone)` : `${key} (${was} → ${now})`);
  }
  return { grown, shrunk };
}

/** Sorted object, so a golden written from a Map is stable. */
export function sortedRecord<V>(entries: Iterable<[string, V]>): Record<string, V> {
  return Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const bullets = (lines: string[]) => lines.map((l) => `  - ${l}`).join('\n');

export interface GateReport {
  /** Gate name, as the spec's describe() title. */
  gate: string;
  /** Spec file name, for the regenerate command. */
  spec: string;
  /** Golden file name under test/golden/. */
  golden: string;
  diff: ShrinkOnlyDiff;
  /** What to do instead of adding a new violation. */
  fix: string;
}

/** The shared failure text: the fix for growth, the tighten step for a shrink. */
export function shrinkOnlyMessage({ gate, spec, golden, diff, fix }: GateReport): string {
  const regen = `\`ARCH_GOLDEN_UPDATE=1 pnpm test -- ${spec}\``;
  const parts: string[] = [];
  if (diff.grown.length > 0) {
    parts.push(
      `${gate}: new violations, not allowlisted in test/golden/${golden}:\n${bullets(diff.grown)}\n\n` +
        `${fix}\n\n` +
        'Do not add them to the golden to get green: the golden only shrinks. Growing it ' +
        `needs a maintainer's approval in the PR; only then run ${regen} and commit the golden.`,
    );
  }
  if (diff.shrunk.length > 0) {
    parts.push(
      `${gate}: allowlisted violations that no longer occur:\n${bullets(diff.shrunk)}\n\n` +
        'The golden only shrinks, and it is tightened in the same PR that fixed them: ' +
        `run ${regen} and commit test/golden/${golden}.`,
    );
  }
  return parts.join('\n\n');
}
