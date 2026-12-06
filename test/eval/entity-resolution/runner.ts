/**
 * Entity-resolution battery. Mechanical and free: the real naming ladder
 * (EntityUpsertService.resolveOrCreateNamedEntity — hint, known, exact,
 * article-variant, translit, code-alias, judge, created) and the real fact
 * write path, against a real SurrealDB; no paid model.
 *
 * dataset.json is a labelled mention stream (README). Each mention is
 * resolved, then its facts are written to the entity it landed on, so later
 * mentions are judged against them, as on the live write path.
 *
 * Two judge modes, both explicit:
 *   - off     the judge is unavailable (harness mode / no key): what the
 *             deterministic ladder settles alone;
 *   - oracle  the judge answers from the gold labels for whatever
 *             candidate the ladder hands it: the ceiling a perfect judge
 *             reaches, i.e. how far candidate generation lets it go. It
 *             never sees a pair the ladder did not surface.
 *   - deferred no judge at ingest (as `off`), then the nightly dedup pass
 *             (DreamsDedupService) with the gold-label judge, run until it
 *             links nothing new: where a keyless or harness install ends
 *             up, since there the connected agent judges the nightly pairs
 *             and nothing at ingest. A mention whose entity the pass
 *             linked to another is scored on the linked identity, rung
 *             `dream`.
 *
 * Three fields reach the identity rules the plain stream cannot (README §
 * 2026-12-06): `ref` founds a mention on a caller's reference through the
 * typed path, so its entity is born named by its reference id (a speaker, a
 * CRM record); `extracted` facts go through the extraction write path —
 * FactResolverService.resolve without the typed-record marker, at the
 * extractor's confidence, as mention-persist writes them; `shown` names the
 * earlier mentions whose entities the extractor's memory context held, and
 * those carrying the mention's name are passed as `declined`, the way
 * parseEntities derives it (declinedEntityIds: same transliterated key).
 *
 * Embeddings are the e2e StubEmbedder (deterministic, meaningless as
 * similarity), so the embedding scan finds nothing real; the transliterated
 * key scan, which is string-based, runs as in production.
 *
 * Run: SURREALDB_URL=ws://… pnpm eval:entity-resolution [--judge=off|oracle|deferred] [--json]
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { Surreal } from 'surrealdb';
import { AppModule } from '../../../src/app.module';
import { EmbedderService } from '../../../src/ai/embedder.service';
import { ExtractorService } from '../../../src/ai/extractor.service';
import { LocalCrossEncoderProvider } from '../../../src/ai/cross-encoder/local-cross-encoder.provider';
import {
  EntityJudgeService,
  entityJudgeUserContent,
  type EntityVerdict,
  type JudgeContext,
} from '../../../src/ai/entity-judge.service';
import { SurrealService } from '../../../src/db/surreal.service';
import { DreamsDedupService } from '../../../src/dreams/dedup.service';
import { TenantRegistryService } from '../../../src/auth/tenant-registry.service';
import { EntityUpsertService } from '../../../src/ingest/entity-upsert.service';
import { FactIngestService } from '../../../src/ingest/fact-ingest.service';
import { FactResolverService } from '../../../src/ingest/fact-resolver.service';
import { nameKey } from '../../../src/common/name-key';
import { PredicateRegistryService } from '../../../src/ai/predicate-registry.service';
import type { FactCardinality } from '../../../src/ai/extractor-internals/types';
import { StubEmbedder, StubExtractor, StubLocalCrossEncoder } from '../../test-doubles';
import { score, type Assignment, type Score } from './score';

interface DatasetMention {
  id: string;
  cluster: string;
  category: string;
  name: string;
  canonical?: string;
  type: string;
  facts: string[];
  /** Founded on a caller's reference: the typed path, named by its id. */
  ref?: { vertical: string; id: string };
  /** Facts the extractor wrote, at its confidence (no typed-record marker). */
  extracted?: Array<{ fact: string; confidence: number }>;
  /** Earlier mentions whose entities the extractor's memory context held. */
  shown?: string[];
}

/**
 * The known entities the extractor was shown under this mention's name and
 * did not pin it to — declinedEntityIds (memory-context.ts) over the
 * entities the `shown` mentions landed on.
 */
function declinedFor(
  m: DatasetMention,
  byId: Map<string, DatasetMention>,
  landed: Map<string, string>,
): string[] {
  const key = nameKey(m.canonical ?? m.name);
  const ids = (m.shown ?? [])
    .filter((id) => {
      const s = byId.get(id);
      return s !== undefined && nameKey(s.canonical ?? s.name) === key;
    })
    .map((id) => landed.get(id))
    .filter((id): id is string => id !== undefined);
  return [...new Set(ids)];
}

type JudgeMode = 'off' | 'oracle' | 'deferred';
const MODES: JudgeMode[] = ['off', 'oracle', 'deferred'];

/**
 * The judge for the battery: unavailable (`off`), or answering from the gold
 * labels (`oracle`; `deferred` once `dreaming`). The ladder calls
 * fetchTopFacts for a candidate and then judge() for it, in that order, so
 * the candidate in question is the last one fetched; the dedup pass fetches
 * both entities of a pair, so the pair is the last two.
 */
class BatteryJudge extends EntityJudgeService {
  current = '';
  /** Every verdict asked for — the judge's cost, the price of candidate generation. */
  calls = 0;
  /** `deferred`: ingest is over and the nightly pass is judging. */
  dreaming = false;
  readonly entityClusters = new Map<string, Set<string>>();
  private lastFetched = '';
  private fetchedBefore = '';

  constructor(
    config: ConfigService,
    private readonly mode: JudgeMode,
  ) {
    super(config);
  }

  override isAvailable(): boolean {
    return this.mode === 'oracle' || (this.mode === 'deferred' && this.dreaming);
  }

  override async fetchTopFacts(
    db: Surreal,
    entityId: string,
    fence?: { userId: string | undefined },
  ): Promise<string> {
    this.fetchedBefore = this.lastFetched;
    this.lastFetched = entityId;
    return super.fetchTopFacts(db, entityId, fence);
  }

  override judge(left: string, right: string, ctx: JudgeContext = {}): Promise<EntityVerdict> {
    this.calls++;
    const holds = this.entityClusters.get(this.lastFetched);
    let v: EntityVerdict;
    if (!this.dreaming) v = holds?.has(this.current) ? 'same' : 'different';
    else {
      const other = this.entityClusters.get(this.fetchedBefore);
      v = [...(holds ?? [])].some((c) => other?.has(c)) ? 'same' : 'different';
    }
    // ER_JUDGE_DUMP=<file>: every question the judge was asked, as the real
    // judge would read it, with the gold verdict — so an agent can answer
    // them blind and be scored (README § Judging for real).
    if (process.env.ER_JUDGE_DUMP) {
      const prompt = entityJudgeUserContent(left, right, ctx);
      appendFileSync(
        process.env.ER_JUDGE_DUMP,
        `${JSON.stringify({ mode: this.mode, prompt, gold: v })}\n`,
      );
    }
    return Promise.resolve(v);
  }
}

function stubEnvironment(): void {
  process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'sk-test-stub';
  process.env.THROTTLE_DISABLED = '1';
  process.env.CHAT_ROUTE_NLI_ENABLED = 'false';
  process.env.CAPABILITY_PROBE_ENABLED = '0';
  process.env.BRAIN_API_KEYS = '[]';
}

async function dropTenant(companyId: string): Promise<void> {
  const ws = process.env.SURREALDB_URL ?? '';
  const http = ws.replace(/^ws/, 'http').replace(/\/rpc$/, '');
  const auth = Buffer.from(
    `${process.env.SURREALDB_USERNAME ?? 'root'}:${process.env.SURREALDB_PASSWORD ?? 'root'}`,
  ).toString('base64');
  const sql = async (db: string, statement: string) =>
    fetch(`${http}/sql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${auth}`,
        'surreal-ns': process.env.SURREALDB_NAMESPACE ?? 'brain',
        'surreal-db': db,
      },
      body: statement,
    }).catch(() => undefined);
  await sql('system', `DELETE tenant_registry WHERE companyId = '${companyId}';`);
  await sql('system', `REMOVE DATABASE IF EXISTS co_${companyId};`);
}

/** The extractor's per-predicate cardinality reading (dataset.json `cardinality`). */
type CardinalityReading = Record<string, FactCardinality>;

async function runMode(
  mode: JudgeMode,
  mentions: DatasetMention[],
  cardinality: CardinalityReading,
): Promise<Score & { judgeCalls: number }> {
  const companyId = `co_er_battery_${mode}_${randomUUID().slice(0, 8)}`;
  let judge: BatteryJudge | undefined;
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(EmbedderService)
    .useValue(new StubEmbedder())
    .overrideProvider(ExtractorService)
    .useValue(new StubExtractor())
    .overrideProvider(LocalCrossEncoderProvider)
    .useValue(new StubLocalCrossEncoder())
    .overrideProvider(EntityJudgeService)
    .useFactory({
      factory: (config: ConfigService) => (judge = new BatteryJudge(config, mode)),
      inject: [ConfigService],
    })
    .compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  try {
    await app.get(TenantRegistryService).register(companyId);
    const surreal = app.get(SurrealService);
    const upsert = app.get(EntityUpsertService);
    const facts = app.get(FactIngestService);
    const registry = app.get(PredicateRegistryService);
    const resolver = app.get(FactResolverService);
    const byId = new Map(mentions.map((m) => [m.id, m]));
    const landed = new Map<string, string>();
    const assignments: Assignment[] = [];
    for (const m of mentions) {
      if (judge) judge.current = m.cluster;
      // The real write path canonicalizes each coinage with the extractor's
      // cardinality reading BEFORE entity resolution runs; so does the battery.
      const canon = new Map<string, string>();
      for (const line of [...m.facts, ...(m.extracted ?? []).map((x) => x.fact)]) {
        const predicate = line.slice(0, line.indexOf(':')).trim();
        const decision = await registry.canonicalize(companyId, predicate, {
          text: line,
          cardinality: cardinality[predicate],
        });
        canon.set(predicate, decision.canonicalId);
      }
      let rung = 'unknown';
      const declined = declinedFor(m, byId, landed);
      const ref = m.ref;
      if (ref) rung = 'ref';
      const entityId = await surreal.withCompany(companyId, (db) =>
        ref
          ? upsert.resolveOrCreateEntity(db, { entityRef: ref } as Parameters<
              EntityUpsertService['resolveOrCreateEntity']
            >[1])
          : upsert.resolveOrCreateNamedEntity({
              db,
              e: {
                name: m.name,
                type: m.type,
                ...(m.canonical ? { canonical: m.canonical } : {}),
                ...(declined.length > 0 ? { declined } : {}),
              },
              hint: undefined,
              _contextRef: { vertical: 'eval' },
              incomingFacts: m.facts,
              onStep: (step) => (rung = step),
            }),
      );
      landed.set(m.id, entityId);
      assignments.push({ mentionId: m.id, entityId, rung });
      process.stderr.write(
        `[er] ${mode} ${assignments.length}/${mentions.length} ${m.id} ${rung}\n`,
      );
      if (judge) {
        const held = judge.entityClusters.get(entityId) ?? new Set<string>();
        judge.entityClusters.set(entityId, held.add(m.cluster));
      }
      for (const line of m.facts) {
        const at = line.indexOf(':');
        await facts.ingestFact(companyId, {
          entityRef: { entityId },
          predicate: line.slice(0, at).trim(),
          object: line.slice(at + 1).trim(),
          validFrom: new Date().toISOString(),
          confidence: 0.9,
          source: { vertical: 'eval', messageId: m.id },
        } as Parameters<FactIngestService['ingestFact']>[1]);
      }
      for (const x of m.extracted ?? []) {
        const at = x.fact.indexOf(':');
        const predicate = x.fact.slice(0, at).trim();
        const alias = canon.get(predicate);
        // The mention path (mention-persist.service.ts): the extractor's
        // confidence, and no `recordOutcomeMetric` — that marker is the
        // typed direct path's, which states whatever it records.
        await surreal.withCompany(companyId, (db) =>
          resolver.resolve(db, {
            companyId,
            entityId,
            predicate,
            predicateAlias: alias !== predicate ? alias : undefined,
            object: x.fact.slice(at + 1).trim(),
            confidence: x.confidence,
            validFrom: new Date(),
            source: { vertical: 'eval', messageId: m.id },
          }),
        );
      }
    }
    if (mode === 'deferred' && judge) {
      judge.dreaming = true;
      await dream(app.get(DreamsDedupService), surreal, { companyId, assignments });
    }
    return { ...score(mentions, assignments), judgeCalls: judge?.calls ?? 0 };
  } finally {
    await app.close();
    await dropTenant(companyId);
  }
}

/**
 * The nightly dedup pass, night after night until one links nothing new
 * (its own memo keeps a refused pair from being asked again), and each
 * mention re-pointed at the identity its entity was linked into.
 */
async function dream(
  dedup: DreamsDedupService,
  surreal: SurrealService,
  { companyId, assignments }: { companyId: string; assignments: Assignment[] },
): Promise<void> {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    const p = parent.get(id);
    return p === undefined || p === id ? id : root(p);
  };
  for (let night = 0; night < 10; night++) {
    const run = await surreal.withCompany(companyId, (db) => dedup.run(db));
    process.stderr.write(
      `[er] deferred night ${night + 1}: ${run.llmJudgements} judged, ${run.identityLinksCreated} linked\n`,
    );
    for (const l of run.identityLinks) {
      const [a, b] = [root(l.survivorId), root(l.loserId)];
      if (a !== b) parent.set(b, a);
    }
    if (run.identityLinksCreated === 0) break;
  }
  for (const a of assignments) {
    const linked = root(a.entityId);
    if (linked !== a.entityId) Object.assign(a, { entityId: linked, rung: 'dream' });
  }
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

function render(mode: JudgeMode, s: Score & { judgeCalls: number }): string {
  const lines = [
    `judge=${mode}`,
    `  pairwise   P ${pct(s.pairwise.precision)}  R ${pct(s.pairwise.recall)}  F1 ${pct(s.pairwise.f1)}` +
      `  (${s.pairwise.correctPairs}/${s.pairwise.predictedPairs} predicted, ${s.pairwise.truePairs} true)`,
    `  B³         P ${pct(s.bcubed.precision)}  R ${pct(s.bcubed.recall)}  F1 ${pct(s.bcubed.f1)}`,
    `  auto-merge precision ${pct(s.autoMerge.precision)} (${s.autoMerge.correct}/${s.autoMerge.attached})`,
    `  links ${s.escalation.links}: ladder ${s.escalation.settledByLadder}, judge ${s.escalation.byJudge}, missed ${s.escalation.missed}`,
    `  rungs ${Object.entries(s.rungs)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')}`,
    `  judge calls ${s.judgeCalls}`,
    '  category              links joined falseMerges',
    ...s.categories.map(
      (c) =>
        `  ${c.category.padEnd(21)} ${String(c.links).padStart(5)} ${String(c.joined).padStart(6)} ${String(c.falseMerges).padStart(11)}`,
    ),
    ...s.falseMerges.map(
      (f) => `  FALSE MERGE ${f.mentionId} onto [${f.entityHolds.join(', ')}] via ${f.rung}`,
    ),
    ...s.missedLinks.map((f) => `  missed ${f.mentionId} (${f.category}) → ${f.rung}`),
  ];
  return lines.join('\n');
}

async function main(): Promise<void> {
  if (!process.env.SURREALDB_URL) throw new Error('SURREALDB_URL is required');
  stubEnvironment();
  const data = JSON.parse(readFileSync(join(__dirname, 'dataset.json'), 'utf8')) as {
    mentions: DatasetMention[];
    cardinality: CardinalityReading & { _doc?: string };
  };
  const { _doc, ...cardinality } = data.cardinality;
  const arg = process.argv.find((a) => a.startsWith('--judge='))?.slice('--judge='.length);
  const modes: JudgeMode[] = MODES.includes(arg as JudgeMode) ? [arg as JudgeMode] : MODES;
  const results: Record<string, Score & { judgeCalls: number }> = {};
  for (const mode of modes) results[mode] = await runMode(mode, data.mentions, cardinality);
  if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 2));
  else for (const mode of modes) console.log(render(mode, results[mode]!));
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
