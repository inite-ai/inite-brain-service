/**
 * Constructor-deps gate (#999, gate 5). A service's constructor is its
 * dependency list: McpService takes 32 and SynthesizeService 17, and each
 * got there one "just one more" at a time behind an
 * `eslint-disable max-params`. The lint cap is 3 (eslint.config.mjs); the
 * disable comment is the escape hatch, and the 2026-11-29 audit counted 106.
 *
 * test/golden/constructor-deps.golden.json pins two numbers, and both only
 * go down:
 *  - every class whose constructor takes more than the cap, with its
 *    parameter count — a new class over the cap, or one more parameter on a
 *    listed class, fails;
 *  - the `eslint-disable … max-params` comments per file.
 * A lower count fails too until the golden is tightened in the same PR.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import {
  type CountGolden,
  diffCounts,
  readGolden,
  repoPath,
  shrinkOnlyMessage,
  sortedRecord,
  sourceOf,
  SRC_FILES,
} from './source-scan';

const SPEC = 'constructor-deps';
const GOLDEN = 'constructor-deps.golden.json';
/** The max-params cap in eslint.config.mjs. */
const MAX_PARAMS = 3;

interface Golden {
  constructorParams: CountGolden;
  maxParamsDisables: CountGolden;
}

const DISABLE_RE = /eslint-disable(?:-next-line|-line)?\b[^\n]*\bmax-params\b/g;

function current(): Golden {
  const ctor: [string, number][] = [];
  const disables: [string, number][] = [];
  for (const abs of SRC_FILES) {
    const file = repoPath(abs);
    const visit = (node: ts.Node): void => {
      if (ts.isClassLike(node)) {
        const c = node.members.find(ts.isConstructorDeclaration);
        const name = node.name?.text ?? '(anonymous)';
        if (c && c.parameters.length > MAX_PARAMS) {
          ctor.push([`${file}::${name}`, c.parameters.length]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceOf(abs));
    const n = [...readFileSync(abs, 'utf8').matchAll(DISABLE_RE)].length;
    if (n > 0) disables.push([file, n]);
  }
  return { constructorParams: sortedRecord(ctor), maxParamsDisables: sortedRecord(disables) };
}

describe(SPEC, () => {
  const tree = current();
  const golden = readGolden<Golden>(GOLDEN, tree);

  it('no constructor grows past its pinned dependency count', () => {
    const message = shrinkOnlyMessage({
      gate: 'Constructor-deps gate (constructorParams)',
      spec: SPEC,
      golden: GOLDEN,
      diff: diffCounts(tree.constructorParams, golden.constructorParams),
      fix:
        `A constructor takes at most ${MAX_PARAMS} parameters, and a listed one never gains ` +
        'one. Split the class by responsibility so each part needs fewer collaborators, ' +
        'inject one facade service that groups related dependencies, or pass per-call ' +
        'inputs as one options object.',
    });
    if (message) throw new Error(message);
  });

  it('the eslint-disable max-params count only goes down', () => {
    const message = shrinkOnlyMessage({
      gate: 'Constructor-deps gate (maxParamsDisables)',
      spec: SPEC,
      golden: GOLDEN,
      diff: diffCounts(tree.maxParamsDisables, golden.maxParamsDisables),
      fix:
        'Do not silence max-params: take one options object, or split the function ' +
        '(see the max-params split patterns used across src/). The lint cap stays the cap.',
    });
    if (message) throw new Error(message);
  });
});
