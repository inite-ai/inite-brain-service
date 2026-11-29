/**
 * DI resolution gate (#999, gate 4). `@Optional()` turns a missing module
 * import into a quiet `undefined`: the feature is off, nothing logs, and
 * the first sign is a dark surface in production (scenes and beliefs were
 * dark on prod that way). `ModuleRef.get(token, { strict: false })` is the
 * same hole by another road.
 *
 * This compiles the real AppModule DI graph, with no lifecycle hooks run:
 * `compile()` instantiates every provider (constructors only), and
 * `onModuleInit` — where Surreal connects and the local models load — is
 * never called, so the spec needs no database, network, Docker or model.
 * OPENAI_API_KEY gets a stub value because the OpenAI client is built in a
 * constructor (the SDK makes no request until called).
 *
 * Then, for every provider and controller in the graph, every `@Optional()`
 * constructor parameter and property is checked against what Nest actually
 * injected. An optional dependency that did not resolve is listed in
 * test/golden/di-resolution.golden.json under `unresolvedOptional`; the
 * list only shrinks. A parameter typed as an interface or primitive
 * (`Object`, `String`, …) is a constructor seam for direct `new X(…)`
 * calls in tests, never a DI injection, and is counted under
 * `constructorSeams` so a new one is a reviewed choice too. A class that
 * declares `@Optional()` but is never instantiated by the graph (built with
 * `new` inside a useFactory) never has those slots filled; it is listed
 * under `outsideGraph`.
 *
 * The `ModuleRef.get(…, { strict: false })` call sites are allowlisted
 * per file in `strictFalseLookups`, and every token they look up must
 * resolve in the compiled graph.
 */
import { Injectable, Optional } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ModulesContainer } from '@nestjs/core';
import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper';
import {
  OPTIONAL_DEPS_METADATA,
  OPTIONAL_PROPERTY_DEPS_METADATA,
  PARAMTYPES_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import { AppModule } from '../src/app.module';
import { FactResolutionService } from '../src/dreams/fact-resolution.service';
import { AffectReaderService } from '../src/affect/affect-reader.service';
import { SafetyReaderService } from '../src/affect/safety-reader.service';
import { VoiceAffectReaderService } from '../src/affect/voice-affect-reader.service';
import { EvidenceUploadService } from '../src/evidence/evidence-upload.service';
import { EvidenceReadService } from '../src/evidence/evidence-read.service';
import { EVIDENCE_STORAGE_ADAPTERS } from '../src/evidence/storage/storage-adapter';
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

const SPEC = 'di-resolution';
const GOLDEN = 'di-resolution.golden.json';

interface Golden {
  unresolvedOptional: CountGolden;
  outsideGraph: CountGolden;
  constructorSeams: CountGolden;
  strictFalseLookups: CountGolden;
}

/** Every token a `strict: false` lookup in src/ asks for. Keep in step with the call sites. */
const STRICT_FALSE_TOKENS: unknown[] = [
  FactResolutionService,
  AffectReaderService,
  SafetyReaderService,
  VoiceAffectReaderService,
  EvidenceUploadService,
  EvidenceReadService,
  EVIDENCE_STORAGE_ADAPTERS,
];

/** design:paramtypes of an interface or primitive: nothing can provide it. */
const SEAM_TYPES = new Set<unknown>([Object, String, Number, Boolean, Array, Function]);

type Ctor = abstract new (...args: never[]) => unknown;

const tokenName = (token: unknown): string => {
  if (typeof token === 'function') return (token as { name: string }).name || '(anonymous)';
  if (typeof token === 'symbol') return token.toString();
  return String(token);
};

/** Unwrap `forwardRef(() => X)`. */
const unwrap = (token: unknown): unknown =>
  token && typeof token === 'object' && 'forwardRef' in token
    ? (token as { forwardRef: () => unknown }).forwardRef()
    : token;

/** The token Nest injects at each constructor index of `type`. */
function ctorTokens(type: Ctor): unknown[] {
  const tokens = [...((Reflect.getMetadata(PARAMTYPES_METADATA, type) as unknown[]) ?? [])];
  const self = (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, type) ?? []) as Array<{
    index: number;
    param: unknown;
  }>;
  for (const { index, param } of self) tokens[index] = param;
  return tokens.map(unwrap);
}

interface Finding {
  key: string;
  seam: boolean;
}

function optionalFindings(wrapper: InstanceWrapper, moduleName: string): Finding[] {
  const type = wrapper.metatype as Ctor | null;
  if (!type || wrapper.inject || typeof type !== 'function') return [];
  const out: Finding[] = [];
  const optional = (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, type) ?? []) as number[];
  const tokens = ctorTokens(type);
  const resolved = wrapper.getCtorMetadata() ?? [];
  for (const index of optional) {
    if (resolved[index]) continue;
    const token = tokens[index];
    out.push({
      key: `${moduleName} › ${type.name}(#${index}: ${tokenName(token)})`,
      seam: SEAM_TYPES.has(token),
    });
  }
  const optionalProps = (Reflect.getMetadata(OPTIONAL_PROPERTY_DEPS_METADATA, type) ??
    []) as string[];
  if (optionalProps.length > 0) {
    const props = (Reflect.getMetadata(PROPERTY_DEPS_METADATA, type) ?? []) as Array<{
      key: string;
      type: unknown;
    }>;
    const injected = new Set((wrapper.getPropertiesMetadata() ?? []).map((p) => p.key));
    for (const key of optionalProps) {
      if (injected.has(key)) continue;
      const token = unwrap(props.find((p) => p.key === key)?.type);
      out.push({
        key: `${moduleName} › ${type.name}.${key}: ${tokenName(token)}`,
        seam: SEAM_TYPES.has(token),
      });
    }
  }
  return out;
}

const STRICT_FALSE_RE = /\bstrict:\s*false\b/g;

/**
 * Classes in src/ that declare an `@Optional()` dependency, by name. One the
 * graph never instantiates is built by hand (`new X(config)` in a
 * useFactory, say), so Nest never fills its optional slots at all.
 */
function classesWithOptional(): Map<string, string> {
  const found = new Map<string, string>();
  for (const abs of SRC_FILES) {
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node) && node.name) {
        const ctor = node.members.find(ts.isConstructorDeclaration);
        const decorated = [
          ...(ctor?.parameters ?? []),
          ...node.members.filter(ts.isPropertyDeclaration),
        ].some((m) =>
          (ts.getDecorators(m) ?? []).some((d) => /^Optional\(/.test(d.expression.getText())),
        );
        if (decorated) found.set(node.name.text, `${repoPath(abs)}::${node.name.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceOf(abs));
  }
  return found;
}

function strictFalseSites(): CountGolden {
  const sites: [string, number][] = [];
  for (const abs of SRC_FILES) {
    const n = [...readFileSync(abs, 'utf8').matchAll(STRICT_FALSE_RE)].length;
    if (n > 0) sites.push([repoPath(abs), n]);
  }
  return sortedRecord(sites);
}

describe(SPEC, () => {
  let mod: TestingModule;
  const savedKey = process.env.OPENAI_API_KEY;
  const tree: Golden = {
    unresolvedOptional: {},
    outsideGraph: {},
    constructorSeams: {},
    strictFalseLookups: {},
  };
  let golden: Golden;

  beforeAll(async () => {
    process.env.OPENAI_API_KEY = savedKey || 'sk-test-stub';
    mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const unresolved: [string, number][] = [];
    const seams: [string, number][] = [];
    const instantiated = new Set<string>();
    for (const module of mod.get(ModulesContainer).values()) {
      const name = module.metatype?.name ?? module.name;
      const wrappers = [
        ...module.providers.values(),
        ...module.controllers.values(),
        ...module.injectables.values(),
      ];
      for (const wrapper of wrappers) {
        if (typeof wrapper.metatype === 'function' && !wrapper.inject) {
          instantiated.add(wrapper.metatype.name);
        }
        for (const f of optionalFindings(wrapper, name)) {
          (f.seam ? seams : unresolved).push([f.key, 1]);
        }
      }
    }
    tree.unresolvedOptional = sortedRecord(unresolved);
    tree.outsideGraph = sortedRecord(
      [...classesWithOptional()]
        .filter(([name]) => !instantiated.has(name))
        .map(([, key]): [string, number] => [key, 1]),
    );
    tree.constructorSeams = sortedRecord(seams);
    tree.strictFalseLookups = strictFalseSites();
    golden = readGolden<Golden>(GOLDEN, tree);
  }, 120_000);

  afterAll(async () => {
    await mod?.close();
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
  });

  it('every @Optional() injection resolves in the AppModule graph', () => {
    const message = shrinkOnlyMessage({
      gate: 'DI resolution gate (unresolvedOptional)',
      spec: SPEC,
      golden: GOLDEN,
      diff: diffCounts(tree.unresolvedOptional, golden.unresolvedOptional),
      fix:
        'An @Optional() dependency resolved to undefined, so the feature behind it is ' +
        "silently off in production. Import the provider's module into the consumer's " +
        'module (and export the provider from it), or, when the dependency is genuinely ' +
        'required, drop @Optional() so a missing import fails the boot loudly.',
    });
    if (message) throw new Error(message);
  });

  it('every class with an @Optional() dependency is built by the DI graph', () => {
    const message = shrinkOnlyMessage({
      gate: 'DI resolution gate (outsideGraph)',
      spec: SPEC,
      golden: GOLDEN,
      diff: diffCounts(tree.outsideGraph, golden.outsideGraph),
      fix:
        'This class declares @Optional() dependencies but no module instantiates it ' +
        'through DI (it is built with `new` in a factory, or its module is not imported), ' +
        'so those dependencies are always undefined. Register the class as a provider and ' +
        'select it with useExisting, or pass the dependency explicitly where it is built ' +
        '(add it to the factory `inject` list) and drop @Optional().',
    });
    if (message) throw new Error(message);
  });

  it('no new interface-typed @Optional() constructor seam', () => {
    const message = shrinkOnlyMessage({
      gate: 'DI resolution gate (constructorSeams)',
      spec: SPEC,
      golden: GOLDEN,
      diff: diffCounts(tree.constructorSeams, golden.constructorSeams),
      fix:
        'An @Optional() parameter typed as an interface or primitive can never be injected; ' +
        'it only exists for tests that call `new X(…)`. Give tests a real provider ' +
        '(an InjectionToken with useValue in the test module) instead of a DI-invisible ' +
        'constructor argument.',
    });
    if (message) throw new Error(message);
  });

  it('ModuleRef strict:false lookups stay allowlisted, and every one resolves', () => {
    const message = shrinkOnlyMessage({
      gate: 'DI resolution gate (strictFalseLookups)',
      spec: SPEC,
      golden: GOLDEN,
      diff: diffCounts(tree.strictFalseLookups, golden.strictFalseLookups),
      fix:
        '`moduleRef.get(token, { strict: false })` finds a provider anywhere in the app and ' +
        'returns nothing when its module is missing. Inject the dependency through the ' +
        'constructor (import its module; use forwardRef() for a real cycle) so a missing ' +
        'import fails the boot.',
    });
    if (message) throw new Error(message);
    const missing = STRICT_FALSE_TOKENS.filter((token) => {
      try {
        return mod.get(token as string, { strict: false }) === undefined;
      } catch {
        return true;
      }
    }).map(tokenName);
    expect(missing).toEqual([]);
  });

  it('the check sees an unresolved optional and skips a resolved one', async () => {
    @Injectable()
    class Present {}
    @Injectable()
    class Absent {}
    @Injectable()
    class Host {
      constructor(
        @Optional() readonly present?: Present,
        @Optional() readonly absent?: Absent,
      ) {}
    }
    const probe = await Test.createTestingModule({ providers: [Host, Present] }).compile();
    const findings = [...probe.get(ModulesContainer).values()].flatMap((m) =>
      [...m.providers.values()].flatMap((w) => optionalFindings(w, 'Probe')),
    );
    await probe.close();
    expect(findings).toEqual([{ key: 'Probe › Host(#1: Absent)', seam: false }]);
  });

  it('the graph was really walked', () => {
    let checked = 0;
    for (const m of mod.get(ModulesContainer).values()) {
      for (const w of [...m.providers.values(), ...m.controllers.values()]) {
        if (typeof w.metatype !== 'function' || w.inject) continue;
        const optional = (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, w.metatype) ??
          []) as number[];
        checked += optional.length;
      }
    }
    // Hundreds of @Optional() parameters live in src/; a walk that saw a
    // handful would make the gate above pass vacuously.
    expect(checked).toBeGreaterThan(200);
  });
});
