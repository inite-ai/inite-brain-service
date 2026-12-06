/**
 * Two different people who share a name stay two entities (#815) — and one
 * person mentioned twice still stays one.
 *
 * The naming ladder's deterministic rungs (exact canonical name / alias,
 * identical transliterated key) used to reuse the first entity carrying the
 * mention's name before anything looked at a fact. "Anna Schmidt", a vet in
 * Munich, and "Anna Schmidt", a software engineer at Orbital in Lisbon, were
 * fused on the second mention, and the dreams dedup — which looks for PAIRS
 * — could never see it afterwards.
 *
 * These tests run the REAL ladder (EntityUpsertService) and the REAL
 * resolver (EntityResolverService) over an in-memory entity table; only the
 * judge's LLM call is stubbed, with verdicts of the shape the judge returns
 * for these inputs (a contradiction on city/profession/employer is
 * "different", consistent or unrelated facts are "same").
 */
import { EntityJudgeService } from '../src/ai/entity-judge.service';
import { nameKey } from '../src/common/name-key';
import { EntityCandidateService } from '../src/ingest/entity-candidates.service';
import { EntityResolverService } from '../src/ingest/entity-resolver.service';
import { EntityUpsertService } from '../src/ingest/entity-upsert.service';

interface Row {
  id: string;
  canonicalName: string;
  aliases: string[];
  nameKeys: string[];
  userId?: string;
  facts: string[];
  /** Outgoing edges as `kind: other entity` lines (works_at, lives_at, …). */
  edges?: string[];
}

const asPairs = (lines: string[]) =>
  lines.map((l) => {
    const at = l.indexOf(': ');
    return { predicate: l.slice(0, at), object: l.slice(at + 2) };
  });

/** A tenant DB that answers the ladder's statements over `rows`. */
function fakeDb(rows: Row[]) {
  let seq = 0;
  const visible = (r: Row) => r.userId === undefined;
  const pick = (r: Row) => ({ id: r.id, canonicalName: r.canonicalName });
  const query = jest.fn(
    async (sql: string, params: Record<string, unknown> = {}): Promise<unknown[]> => {
      if (sql.includes('canonicalNameLc = $name')) {
        const name = String(params.name);
        const raw = String(params.rawName);
        return [
          rows
            .filter(
              (r) =>
                visible(r) && (r.canonicalName.toLowerCase() === name || r.aliases.includes(raw)),
            )
            .map(pick),
        ];
      }
      if (sql.includes('nameKeys CONTAINS $key')) {
        return [
          rows.filter((r) => visible(r) && r.nameKeys.includes(String(params.key))).map(pick),
        ];
      }
      // The judge-less evidence reads: an entity's live facts and edges.
      if (sql.includes('FROM knowledge_fact') && 'eid' in params) {
        const r = rows.find((x) => x.id === String(params.eid));
        return [asPairs(r?.facts ?? [])];
      }
      if (sql.includes('FROM knowledge_edge') && 'eid' in params) {
        const r = rows.find((x) => x.id === String(params.eid));
        return [asPairs(r?.edges ?? [])];
      }
      if (sql.startsWith('CREATE')) {
        const d = params.d as { canonicalName: string; aliases: string[]; nameKeys: string[] };
        const row: Row = {
          id: `knowledge_entity:new${++seq}`,
          canonicalName: d.canonicalName,
          aliases: d.aliases,
          nameKeys: d.nameKeys,
          facts: [],
        };
        rows.push(row);
        return [[{ id: row.id }]];
      }
      // Key stamps, the candidate scans of step 3 (misses here), anything else.
      return [[]];
    },
  );
  return { query, rows };
}

/**
 * A judge with a realistic verdict: different when the two sides place the
 * person in different cities or professions, same otherwise. The facts it
 * reads come from the in-memory rows, as `fetchTopFacts` would render them.
 */
function stubJudge(rows: Row[]) {
  const CLUES = ['Munich', 'Lisbon', 'vet', 'software engineer'];
  const clues = (text: string) => CLUES.filter((c) => text.includes(c));
  const judge = jest.fn(async (existing: string, incoming: string) => {
    const a = clues(existing);
    const b = clues(incoming);
    if (a.length === 0 || b.length === 0) return 'same';
    return a.some((c) => b.includes(c)) ? 'same' : 'different';
  });
  const fetchTopFacts = jest.fn(async (_db: unknown, id: string) => {
    const facts = rows.find((r) => r.id === id)?.facts ?? [];
    return facts.length > 0 ? facts.map((f) => `- ${f}`).join('\n') : '(no facts)';
  });
  return {
    isAvailable: () => true,
    judge,
    fetchTopFacts,
  } as unknown as EntityJudgeService & { judge: jest.Mock; fetchTopFacts: jest.Mock };
}

function makeLadder(rows: Row[], cfg: Record<string, string> = {}) {
  const config = {
    get: (k: string, d?: string) =>
      k in cfg ? cfg[k] : k === 'INGEST_INLINE_RESOLUTION_ENABLED' ? '1' : d,
  } as never;
  const embedder = { embed: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]) } as never;
  const judge = stubJudge(rows);
  const resolver = new EntityResolverService(
    config,
    judge,
    new EntityCandidateService(config, embedder),
  );
  const upsert = new EntityUpsertService(resolver);
  const db = fakeDb(rows);
  const steps: string[] = [];
  const resolve = (name: string, incomingFacts: string[], type = 'staff', declined?: string[]) =>
    upsert.resolveOrCreateNamedEntity({
      db: db as never,
      e: { name, type, ...(declined ? { declined } : {}) },
      hint: undefined,
      _contextRef: { vertical: 'chat' },
      incomingFacts,
      onStep: (s) => steps.push(s),
    });
  return { resolve, judge, db, steps };
}

const vet = (): Row => ({
  id: 'knowledge_entity:vet',
  canonicalName: 'Anna Schmidt',
  aliases: ['Anna Schmidt'],
  nameKeys: [nameKey('Anna Schmidt')],
  facts: ['occupation: vet', 'runs: small animal clinic', 'located_in: Munich'],
});

const ENGINEER_FACTS = ['employer: Orbital', 'role: software engineer', 'lives_in: Lisbon'];

describe('same name, different person (#815)', () => {
  it('a mention whose facts contradict the same-named entity mints a new entity', async () => {
    const rows = [vet()];
    const { resolve, judge, steps } = makeLadder(rows);
    const id = await resolve('Anna Schmidt', ENGINEER_FACTS);
    expect(id).not.toBe('knowledge_entity:vet');
    expect(steps).toEqual(['created']);
    expect(rows).toHaveLength(2);
    // The judge was asked about the exact-name candidate with both names
    // and told the names are identical — the hint that asks only whether
    // the facts contradict.
    expect(judge.judge).toHaveBeenCalledTimes(1);
    expect(judge.judge.mock.calls[0]![2]).toMatchObject({
      similarity: 'same-name',
      names: { a: 'Anna Schmidt', b: 'Anna Schmidt' },
    });
  });

  it('the same person mentioned again with consistent facts is still reused', async () => {
    const rows = [vet()];
    const { resolve, steps } = makeLadder(rows);
    expect(await resolve('Anna Schmidt', ['works_in: Munich', 'treats: our dog'])).toBe(
      'knowledge_entity:vet',
    );
    expect(steps).toEqual(['exact']);
    expect(rows).toHaveLength(1);
  });

  it('a mention with no facts is reused without a judge call — nothing to contradict', async () => {
    const rows = [vet()];
    const { resolve, judge, steps } = makeLadder(rows);
    expect(await resolve('Anna Schmidt', [])).toBe('knowledge_entity:vet');
    expect(steps).toEqual(['exact']);
    expect(judge.judge).not.toHaveBeenCalled();
  });

  it('a candidate with no facts is reused without a judge call', async () => {
    const rows = [{ ...vet(), facts: [] }];
    const { resolve, judge } = makeLadder(rows);
    expect(await resolve('Anna Schmidt', ENGINEER_FACTS)).toBe('knowledge_entity:vet');
    expect(judge.judge).not.toHaveBeenCalled();
  });

  it('an "unsure" verdict on facts that do not clash keeps the reuse', async () => {
    const rows = [vet()];
    const { resolve, judge } = makeLadder(rows);
    judge.judge.mockResolvedValue('unsure');
    expect(await resolve('Anna Schmidt', ['treats: our dog', 'located_in: Munich'])).toBe(
      'knowledge_entity:vet',
    );
  });

  it('an "unsure" verdict on clashing facts is no licence to merge (#815)', async () => {
    // "unsure" is also what the judge answers when its call fails (a
    // timeout, a refused key, the budget): the name alone then fused the
    // vet and the engineer. Unconfirmed + contradicted = someone else.
    const rows = [vet()];
    const { resolve, judge, steps } = makeLadder(rows);
    judge.judge.mockResolvedValue('unsure');
    const id = await resolve('Anna Schmidt', ENGINEER_FACTS);
    expect(id).not.toBe('knowledge_entity:vet');
    expect(steps).toEqual(['created']);
    expect(rows).toHaveLength(2);
  });

  // Cyrillic and Latin spellings that fold to one key ("ivan petrov").
  const ivan = (): Row => ({
    id: 'knowledge_entity:ivan',
    canonicalName: 'Ivan Petrov',
    aliases: ['Ivan Petrov'],
    nameKeys: [nameKey('Ivan Petrov')],
    facts: ['occupation: vet', 'located_in: Munich'],
  });

  it('a transliterated spelling of the same person still merges through the key', async () => {
    const rows = [ivan()];
    const { resolve, steps } = makeLadder(rows);
    expect(nameKey('Иван Петров')).toBe(nameKey('Ivan Petrov'));
    expect(await resolve('Иван Петров', ['профессия: vet', 'город: Munich'])).toBe(
      'knowledge_entity:ivan',
    );
    expect(steps).toEqual(['translit']);
  });

  it('a transliterated spelling that contradicts the entity is someone else', async () => {
    const rows = [ivan()];
    const { resolve, steps } = makeLadder(rows);
    const id = await resolve('Иван Петров', ENGINEER_FACTS);
    expect(id).not.toBe('knowledge_entity:ivan');
    expect(steps).toEqual(['created']);
  });

  it('once both exist, a later mention lands on the one its facts fit', async () => {
    const rows = [vet()];
    const { resolve } = makeLadder(rows);
    const engineer = await resolve('Anna Schmidt', ENGINEER_FACTS);
    rows.find((r) => r.id === engineer)!.facts.push(...ENGINEER_FACTS);
    // Lisbon engineer again — not the vet, and not a third Anna.
    expect(await resolve('Anna Schmidt', ['writes: Rust', 'role: software engineer'])).toBe(
      engineer,
    );
    // The vet again.
    expect(await resolve('Anna Schmidt', ['occupation: vet'])).toBe('knowledge_entity:vet');
    expect(rows).toHaveLength(2);
  });

  it('a shorter name of a known person still reaches the judge and merges', async () => {
    // "Anna" after "Anna Schmidt" misses every exact rung and is found by
    // the resolver's name-part scan — the contradiction guard must not
    // stand in its way.
    const rows = [vet()];
    const { resolve, db, steps } = makeLadder(rows);
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('string::starts_with($k, $pre)')) {
        return [
          [
            {
              entityId: 'knowledge_entity:vet',
              canonicalName: 'Anna Schmidt',
              nameKeys: ['anna schmidt'],
            },
          ],
        ];
      }
      return [[]];
    });
    expect(await resolve('Anna', ['treats: our dog'])).toBe('knowledge_entity:vet');
    expect(steps).toEqual(['judge']);
  });

  it('a personal entity of the same name is never a candidate (scope fence kept)', async () => {
    const rows = [{ ...vet(), userId: 'u1' }];
    const { resolve, db, judge } = makeLadder(rows);
    const id = await resolve('Anna Schmidt', ['occupation: vet']);
    expect(id).not.toBe('knowledge_entity:vet');
    expect(judge.fetchTopFacts).not.toHaveBeenCalledWith(expect.anything(), 'knowledge_entity:vet');
    const ladderSql = db.query.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes('canonicalNameLc = $name') || s.includes('nameKeys CONTAINS $key'));
    expect(ladderSql.length).toBeGreaterThan(0);
    for (const sql of ladderSql) expect(sql).toContain('userId IS NONE');
  });
});

/**
 * The issue's own two mentions as the extractor files them, with no judge
 * (no model key, harness mode, the resolver off). The two sides name the
 * same attributes with different predicates — `occupation` / `role`,
 * `located_in` / `lives_in` — and the city of one sits on an edge, so a
 * comparison of identical single-valued predicates found nothing to
 * disagree on and the name merged them.
 */
describe('same name, different person, no judge (#815)', () => {
  const OFF = { INGEST_INLINE_RESOLUTION_ENABLED: '0' };
  const munichVet = (): Row => ({
    id: 'knowledge_entity:vet',
    canonicalName: 'Anna Schmidt',
    aliases: ['Anna Schmidt'],
    nameKeys: [nameKey('Anna Schmidt')],
    facts: ['occupation: vet', 'runs: small animal clinic', 'treats: our dog'],
    edges: ['located_in: Munich'],
  });
  // "Anna Schmidt joined Orbital as a software engineer in Lisbon last
  // spring; she writes Rust." — the employer arrives as an edge line.
  const LISBON_ENGINEER = [
    'role: software engineer',
    'writes: Rust',
    'works_at: Orbital',
    'lives_in: Lisbon',
  ];

  it('the Lisbon engineer is not filed under the Munich vet', async () => {
    const rows = [munichVet()];
    const { resolve, judge, steps } = makeLadder(rows, OFF);
    const id = await resolve('Anna Schmidt', LISBON_ENGINEER);
    expect(id).not.toBe('knowledge_entity:vet');
    expect(steps).toEqual(['created']);
    expect(rows).toHaveLength(2);
    expect(judge.judge).not.toHaveBeenCalled();
  });

  it('the vet mentioned again, in other words, is still the vet', async () => {
    const rows = [munichVet()];
    const { resolve, steps } = makeLadder(rows, OFF);
    expect(
      await resolve('Anna Schmidt', ['profession: Vet', 'works_in_city: Munich, Bavaria']),
    ).toBe('knowledge_entity:vet');
    expect(steps).toEqual(['exact']);
  });

  it('facts about other things than who she is are no contradiction', async () => {
    const rows = [munichVet()];
    const { resolve } = makeLadder(rows, OFF);
    expect(await resolve('Anna Schmidt', ['recommended: a new diet for Rex'])).toBe(
      'knowledge_entity:vet',
    );
  });

  it('one attribute in common outweighs another that changed (a move)', async () => {
    // Same employer, a new city: the person moved. Something identifies her.
    const rows: Row[] = [
      {
        ...munichVet(),
        id: 'knowledge_entity:eng',
        facts: ['role: software engineer'],
        edges: ['works_at: Orbital', 'lives_in: Munich'],
      },
    ];
    const { resolve } = makeLadder(rows, OFF);
    expect(await resolve('Anna Schmidt', LISBON_ENGINEER)).toBe('knowledge_entity:eng');
  });

  it('an ended value is history, not a contradiction', async () => {
    const rows = [munichVet()];
    const { resolve, db } = makeLadder(rows, OFF);
    const base = db.query.getMockImplementation()!;
    db.query.mockImplementation(async (sql: string, params: Record<string, unknown> = {}) => {
      if (sql.includes('FROM knowledge_edge') && 'eid' in params) {
        return [[{ predicate: 'located_in', object: 'Munich', ended: true }]];
      }
      if (sql.includes('FROM knowledge_fact') && 'eid' in params) {
        return [[{ predicate: 'treats', object: 'our dog' }]];
      }
      return base(sql, params);
    });
    expect(await resolve('Anna Schmidt', ['lives_in: Lisbon'])).toBe('knowledge_entity:vet');
  });

  it('with both stored, each later mention finds its own Anna', async () => {
    const rows = [munichVet()];
    const { resolve } = makeLadder(rows, OFF);
    const engineer = await resolve('Anna Schmidt', LISBON_ENGINEER);
    const eng = rows.find((r) => r.id === engineer)!;
    eng.facts.push('role: software engineer', 'writes: Rust');
    eng.edges = ['works_at: Orbital', 'lives_in: Lisbon'];
    expect(await resolve('Anna Schmidt', ['employer: Orbital'])).toBe(engineer);
    expect(await resolve('Anna Schmidt', ['occupation: vet'])).toBe('knowledge_entity:vet');
    expect(rows).toHaveLength(2);
  });
});

/**
 * LongMemEval, harness extraction: the extractor read "my yoga instructor
 * Rachel at Yoga Bliss" with the user's Arabic classmate Rachel in front of
 * it as a KNOWN ENTITY, and wrote a NEW entity (`known: null`). The exact
 * rung found the classmate by name, nothing on either side named the same
 * attribute (`unrelated`), and the judge-less answer reused her: one node,
 * two people. The extractor's refusal to pin is a resolution decision made
 * where the sentence was read — the classmate is a `declined` candidate,
 * and a name alone no longer files the mention under her.
 */
describe('a known entity the extractor declined to pin is not reused on its name alone', () => {
  const OFF = { INGEST_INLINE_RESOLUTION_ENABLED: '0' };
  const classmate = (): Row => ({
    id: 'knowledge_entity:rachel',
    canonicalName: 'Rachel',
    aliases: ['Rachel'],
    nameKeys: [nameKey('Rachel')],
    facts: ['classmate_in: Arabic class', 'heritage: Lebanese'],
  });
  const INSTRUCTOR = ['occupation: Vinyasa yoga instructor', 'works_at: Yoga Bliss'];

  it('without the decline (no memory shown) the name rung still reuses, as before', async () => {
    const rows = [classmate()];
    const { resolve, steps } = makeLadder(rows, OFF);
    expect(await resolve('Rachel', INSTRUCTOR, 'person')).toBe('knowledge_entity:rachel');
    expect(steps).toEqual(['exact']);
  });

  it('declined + nothing in common: a new entity, left for the dedup pass to pair', async () => {
    const rows = [classmate()];
    const { resolve, steps } = makeLadder(rows, OFF);
    const id = await resolve('Rachel', INSTRUCTOR, 'person', ['knowledge_entity:rachel']);
    expect(id).not.toBe('knowledge_entity:rachel');
    expect(steps).toEqual(['created']);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.facts).toEqual(classmate().facts);
  });

  it('declined + no facts at all: nothing to confirm, a new entity', async () => {
    const rows = [classmate()];
    const { resolve, steps } = makeLadder(rows, OFF);
    await resolve('Rachel', [], 'person', ['knowledge_entity:rachel']);
    expect(steps).toEqual(['created']);
  });

  it('declined but the facts confirm who she is: reused (a missed pin, not a new person)', async () => {
    const rows: Row[] = [{ ...classmate(), facts: ['occupation: yoga instructor'] }];
    const { resolve, steps } = makeLadder(rows, OFF);
    expect(await resolve('Rachel', INSTRUCTOR, 'person', ['knowledge_entity:rachel'])).toBe(
      'knowledge_entity:rachel',
    );
    expect(steps).toEqual(['exact']);
  });

  it('only the declined candidate is held back: an undeclined namesake is still reused', async () => {
    const other: Row = { ...classmate(), id: 'knowledge_entity:rachel2', facts: [] };
    const rows = [classmate(), other];
    const { resolve } = makeLadder(rows, OFF);
    expect(await resolve('Rachel', INSTRUCTOR, 'person', ['knowledge_entity:rachel'])).toBe(
      'knowledge_entity:rachel2',
    );
  });

  it('with a judge, "unsure" on a declined candidate is no licence; "same" is', async () => {
    const config = {
      get: (k: string, d?: string) => (k === 'INGEST_INLINE_RESOLUTION_ENABLED' ? '1' : d),
    } as never;
    const judge = {
      isAvailable: () => true,
      fetchTopFacts: jest.fn().mockResolvedValue('- heritage: Lebanese'),
      judge: jest.fn().mockResolvedValueOnce('unsure').mockResolvedValueOnce('same'),
    };
    const svc = new EntityResolverService(
      config,
      judge as never,
      new EntityCandidateService(config, { embed: jest.fn() } as never),
    );
    const db = { query: jest.fn(async () => [[]]) };
    const ask = () =>
      svc.confirmSameName({
        db: db as never,
        name: 'Rachel',
        candidates: [{ entityId: 'knowledge_entity:rachel' }],
        incomingFacts: INSTRUCTOR,
        declined: ['knowledge_entity:rachel'],
      });
    expect(await ask()).toEqual({ kind: 'distinct' });
    expect(await ask()).toEqual({ kind: 'reuse', entityId: 'knowledge_entity:rachel' });
  });
});

describe('EntityResolverService.confirmSameName', () => {
  function make(verdicts: string[], facts = '- occupation: vet') {
    const config = {
      get: (k: string, d?: string) => (k === 'INGEST_INLINE_RESOLUTION_ENABLED' ? '1' : d),
    } as never;
    const judge = {
      isAvailable: () => true,
      fetchTopFacts: jest.fn().mockResolvedValue(facts),
      judge: jest.fn(),
    };
    for (const v of verdicts) judge.judge.mockResolvedValueOnce(v);
    const svc = new EntityResolverService(
      config,
      judge as never,
      new EntityCandidateService(config, { embed: jest.fn() } as never),
    );
    return { svc, judge };
  }
  const C = [{ entityId: 'knowledge_entity:a' }, { entityId: 'knowledge_entity:b' }];
  const call = (svc: EntityResolverService) =>
    svc.confirmSameName({
      db: {} as never,
      name: 'Anna Schmidt',
      candidates: C,
      incomingFacts: ['role: software engineer'],
    });

  it('prefers a later "same" over an earlier "unsure"', async () => {
    const { svc } = make(['unsure', 'same']);
    expect(await call(svc)).toEqual({ kind: 'reuse', entityId: 'knowledge_entity:b' });
  });

  it('skips a "different" candidate for the next one', async () => {
    const { svc } = make(['different', 'unsure']);
    expect(await call(svc)).toEqual({ kind: 'reuse', entityId: 'knowledge_entity:b' });
  });

  it('stops at the first "same" — no call for the rest', async () => {
    const { svc, judge } = make(['same', 'same']);
    expect(await call(svc)).toEqual({ kind: 'reuse', entityId: 'knowledge_entity:a' });
    expect(judge.judge).toHaveBeenCalledTimes(1);
  });

  it('an "unsure" candidate the facts confirm wins over one they leave open', async () => {
    const { svc } = make(['unsure', 'unsure']);
    const db = {
      query: jest.fn(async (sql: string, params: Record<string, unknown> = {}) => {
        if (sql.includes('FROM knowledge_edge') && String(params.eid) === 'knowledge_entity:b') {
          return [[{ predicate: 'works_at', object: 'Orbital' }]];
        }
        return [[]];
      }),
    };
    expect(
      await svc.confirmSameName({
        db: db as never,
        name: 'Anna Schmidt',
        candidates: C,
        incomingFacts: ['employer: Orbital'],
      }),
    ).toEqual({ kind: 'reuse', entityId: 'knowledge_entity:b' });
  });

  it('a failing evidence read after "unsure" keeps the candidate (never throws)', async () => {
    const { svc } = make(['unsure']);
    const db = { query: jest.fn().mockRejectedValue(new Error('surreal down')) };
    expect(
      await svc.confirmSameName({
        db: db as never,
        name: 'Anna Schmidt',
        candidates: [C[0]!],
        incomingFacts: ['lives_in: Lisbon'],
      }),
    ).toEqual({ kind: 'reuse', entityId: 'knowledge_entity:a' });
  });

  it('is distinct only when every candidate is contradicted', async () => {
    const { svc } = make(['different', 'different']);
    expect(await call(svc)).toEqual({ kind: 'distinct' });
  });

  it('a failing fact read counts as nothing to contradict (never throws)', async () => {
    const { svc, judge } = make([]);
    judge.fetchTopFacts.mockRejectedValue(new Error('surreal down'));
    expect(await call(svc)).toEqual({ kind: 'reuse', entityId: 'knowledge_entity:a' });
    expect(judge.judge).not.toHaveBeenCalled();
  });
});

describe('EntityJudgeService — the same-name hint', () => {
  it('tells the judge the names are identical and asks only for a contradiction', async () => {
    const config = {
      get: (k: string, d?: string) => (k === 'OPENAI_API_KEY' ? 'sk-test' : d),
    } as never;
    const svc = new EntityJudgeService(config);
    const create = jest.fn().mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ verdict: 'different' }) } }],
    });
    (svc as unknown as { openai: unknown }).openai = { chat: { completions: { create } } };
    expect(
      await svc.judge('- located_in: Munich', '- lives_in: Lisbon', {
        cosine: 1,
        similarity: 'same-name',
        names: { a: 'Anna Schmidt', b: 'Anna Schmidt' },
      }),
    ).toBe('different');
    const prompt = JSON.stringify(create.mock.calls[0][0].messages);
    expect(prompt).toContain('The two names are identical');
    expect(prompt).toContain('A shared name alone is not identity');
    expect(prompt).not.toContain('Cosine name-similarity');
  });
});
