/**
 * No runtime import cycle under src/. A cycle in emitted CommonJS means
 * one module of it runs against a half-initialised other: a class or
 * schema that reads as `undefined` at load time depending on which file
 * was required first. source-plane.schema.ts carried a comment explaining
 * the export order that kept its cycle working. The graph is acyclic now,
 * and this keeps it that way.
 *
 * Only edges that survive compilation count: `import type`, and named
 * imports that are all `type`, are erased and cannot form a runtime cycle.
 * Imports used only as types but not marked `type` are counted on purpose:
 * mark them, as the gate's failure message says.
 */
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { erased, runtimeImports, SRC, SRC_FILES } from './source-scan';

const FILES = new Set(SRC_FILES);

/** Strongly connected components with more than one file (Tarjan). */
function cycles(graph: Map<string, string[]>): string[][] {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  const visit = (v: string): void => {
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const component: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      if (component.length > 1) found.push(component.sort());
    }
  };
  for (const v of [...graph.keys()].sort()) if (!index.has(v)) visit(v);
  return found;
}

describe('import graph', () => {
  it('src/ has no runtime import cycle', () => {
    const graph = new Map([...FILES].map((f) => [f, runtimeImports(f)]));
    const found = cycles(graph).map((c) => c.map((f) => relative(SRC, f)));
    // A failure lists each cycle. Break it by moving what both sides need
    // into a leaf module (see src/common/env-flag.ts, src/db/run-transaction.ts),
    // or mark an import used only as a type with `import type`.
    expect(found).toEqual([]);
  });

  it('the detector sees a cycle, and ignores a type-only edge', () => {
    const a = join(SRC, '__a.ts');
    const b = join(SRC, '__b.ts');
    expect(
      cycles(
        new Map([
          [a, [b]],
          [b, [a]],
        ]),
      ),
    ).toEqual([[a, b].sort()]);
    expect(
      cycles(
        new Map([
          [a, [b]],
          [b, []],
        ]),
      ),
    ).toEqual([]);
    const typeOnly = ts.createSourceFile(
      'x.ts',
      "import type { A } from './a';\nimport { type B } from './b';\nimport { C } from './c';",
      ts.ScriptTarget.Latest,
    );
    const kept = typeOnly.statements.filter(
      (s): s is ts.ImportDeclaration => ts.isImportDeclaration(s) && !erased(s),
    );
    expect(kept.map((s) => (s.moduleSpecifier as ts.StringLiteral).text)).toEqual(['./c']);
  });
});
