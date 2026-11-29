/**
 * MemoryContextService (src/ingest/memory-context.service.ts): the
 * read-only reader the extractor's memory context comes from.
 *  - the conversation's earlier turns, oldest first, without the turn
 *    itself, fenced to the user;
 *  - names from the turn, the earlier turns and the participants go
 *    through the resolver's read-only lookup; handles follow that order;
 *  - facts are capped per entity and keyed on the entity handle;
 *  - the vocabulary read is cached per tenant, an empty one is not;
 *  - a failing read degrades to the date alone, never to a throw.
 */
import { MemoryContextService, newestEdges } from '../src/ingest/memory-context.service';

interface Q {
  sql: string;
  params: Record<string, unknown> | undefined;
}

function make(opts: { fail?: boolean; predicates?: string[]; own?: string } = {}) {
  const queries: Q[] = [];
  const db = {
    query: jest.fn(async (sql: string, params?: Record<string, unknown>) => {
      queries.push({ sql, params });
      if (opts.fail) throw new Error('db down');
      // The in-use read (inUse): nothing in conflict, expected or used.
      if (sql.includes('FROM memory_outcome_stat')) return [[], []];
      if (sql.includes('FROM episode')) {
        if (params?.c !== 'conv') return [[]];
        return [
          [
            {
              speaker: 'Mike',
              text: 'turn two',
              occurredAt: '2026-09-12T10:00:00Z',
              messageId: 'b',
            },
            { speaker: null, text: 'turn one', occurredAt: '2026-09-10T10:00:00Z', messageId: 'a' },
          ],
        ];
      }
      // What the user's own entity is linked to (linkedToOwn).
      if (sql.includes('in = $own')) {
        return [[{ in: String(params?.own), out: 'knowledge_entity:laptop' }]];
      }
      if (sql.includes('FROM knowledge_entity') || sql.includes('mergedInto FROM $ids')) {
        return [
          [
            { id: 'knowledge_entity:me', canonicalName: 'Me', type: 'customer' },
            { id: 'knowledge_entity:laptop', canonicalName: 'ThinkPad X1', type: 'asset' },
            { id: 'knowledge_entity:rk', canonicalName: 'RK Imóveis', type: 'customer' },
            { id: 'knowledge_entity:rui', canonicalName: 'Rui Almeida', type: 'customer' },
            { id: 'knowledge_entity:old', canonicalName: 'Old', type: 'other', mergedInto: 'x' },
          ],
        ];
      }
      if (sql.includes('GROUP BY predicate')) {
        return [
          (opts.predicates ?? ['monthly_budget', 'project_start']).map((p) => ({
            predicate: p,
            n: 3,
          })),
        ];
      }
      if (sql.includes('FROM knowledge_edge')) {
        return [
          [
            {
              id: 'knowledge_edge:x1',
              in: 'knowledge_entity:rk',
              out: 'knowledge_entity:fly',
              kind: 'runs_on',
              fromName: 'RK Imóveis',
              toName: 'Fly.io',
              createdAt: '2026-09-11T00:00:00Z',
            },
            {
              id: 'knowledge_edge:x2',
              in: 'knowledge_entity:pedro',
              out: 'knowledge_entity:rui',
              kind: 'covers_for',
              fromName: 'Pedro Lima',
              toName: 'Rui Almeida',
              createdAt: '2026-09-17T00:00:00Z',
            },
            {
              id: 'knowledge_edge:x3',
              in: 'knowledge_entity:rui',
              out: 'knowledge_entity:rk',
              kind: 'works_at',
              fromName: 'Rui Almeida',
              toName: 'RK Imóveis',
              createdAt: '2026-09-10T00:00:00Z',
            },
          ],
        ];
      }
      if (sql.includes('FROM knowledge_fact')) {
        return [
          [
            {
              id: 'knowledge_fact:1',
              entityId: 'knowledge_entity:rk',
              predicate: 'a',
              object: '1',
              validFrom: '2026-09-16T00:00:00Z',
            },
            {
              id: 'knowledge_fact:2',
              entityId: 'knowledge_entity:rk',
              predicate: 'b',
              object: '2',
              validFrom: '2026-09-15T00:00:00Z',
            },
            {
              id: 'knowledge_fact:3',
              entityId: 'knowledge_entity:rui',
              predicate: 'c',
              object: '3',
              validFrom: '2026-09-14T00:00:00Z',
            },
            {
              id: 'knowledge_fact:4',
              entityId: 'knowledge_entity:unknown',
              predicate: 'd',
              object: '4',
              validFrom: '2026-09-13T00:00:00Z',
            },
          ],
        ];
      }
      return [[]];
    }),
  };
  const surreal = {
    withCompany: async (_c: string, fn: (d: typeof db) => Promise<unknown>) => fn(db),
  };
  const lookups: string[] = [];
  const entities = {
    resolveExistingByName: jest.fn(async (_d: unknown, e: { name: string }) => {
      lookups.push(e.name);
      if (e.name === 'RK Imóveis') return 'knowledge_entity:rk';
      if (e.name === 'Rui') return 'knowledge_entity:rui';
      if (e.name === 'Old') return 'knowledge_entity:old';
      return null;
    }),
    resolveExistingByNamePart: jest.fn(async () => null as string | null),
  };
  const ner = {
    isReady: () => true,
    extract: jest.fn(async (text: string) => {
      if (text === 'current') return [{ text: 'Rui', type: 'PER', start: 0, end: 3, score: 0.99 }];
      if (text === 'turn two')
        return [{ text: 'RK Imóveis', type: 'ORG', start: 0, end: 10, score: 0.99 }];
      if (text === 'turn one') return [{ text: 'Old', type: 'ORG', start: 0, end: 3, score: 0.99 }];
      if (text === 'sold the Ninja')
        return [{ text: 'Ninja', type: 'MISC', start: 9, end: 14, score: 0.9 }];
      return [];
    }),
  };
  // The user's own entity, by key (UserEntityService.lookup) — never by name.
  const users = {
    lookup: jest.fn(async (_d: unknown, userId: string) =>
      opts.own ? { id: opts.own, name: userId, named: false } : null,
    ),
  };
  const svc = new MemoryContextService(
    surreal as never,
    entities as never,
    ner as never,
    users as never,
  );
  return { svc, queries, lookups, ner, users, entities };
}

describe('MemoryContextService.build', () => {
  it('reads the conversation, resolves the names in order, keys facts on the handles', async () => {
    const { svc, queries, lookups } = make();
    const ctx = await svc.build({
      companyId: 'co',
      text: 'current',
      occurredAt: '2026-09-16T11:00:00Z',
      conversationId: 'conv',
      messageId: 'c',
      userId: 'u1',
      participants: ['Mike'],
    });
    expect(ctx?.occurredAt).toBe('2026-09-16T11:00:00Z');
    // Oldest first, the current message excluded by the query.
    expect(ctx?.recentTurns.map((t) => t.text)).toEqual(['turn one', 'turn two']);
    const episodeQ = queries.find((q) => q.sql.includes('FROM episode'))!;
    expect(episodeQ.sql).toContain('messageId != $m');
    expect(episodeQ.sql).toContain('userId IS NONE OR userId = $u');
    expect(episodeQ.params).toMatchObject({ c: 'conv', m: 'c', u: 'u1' });
    // The participant first, then the turn's names, then the earlier turns' (newest first).
    expect(lookups).toEqual(['Mike', 'Rui', 'RK Imóveis', 'Old']);
    // A merged row is not a known entity; handles follow the lookup order.
    expect(ctx?.entities).toEqual([
      { handle: 'e1', id: 'knowledge_entity:rui', name: 'Rui Almeida', type: 'customer' },
      { handle: 'e2', id: 'knowledge_entity:rk', name: 'RK Imóveis', type: 'customer' },
    ]);
    // Facts keyed on the handle; a fact of an entity not in the list is
    // dropped; the relations follow under the same series.
    expect(ctx?.facts.map((f) => `${f.handle}:${f.entityHandle}:${f.id}`)).toEqual([
      'm1:e2:knowledge_fact:1',
      'm2:e2:knowledge_fact:2',
      'm3:e1:knowledge_fact:3',
      'm4:e2:knowledge_edge:x1',
      'm5:e1:knowledge_edge:x2',
      'm6:e1:knowledge_edge:x3',
    ]);
    expect(ctx?.facts[0]?.since).toBe('2026-09-16');
    expect(ctx?.predicates).toEqual(['monthly_budget', 'project_start']);
  });

  it("the known entities' relations follow the facts under the same handles, in their direction", async () => {
    const { svc, queries } = make();
    const ctx = await svc.build({ companyId: 'co', text: 'current', userId: 'u1' });
    const edgeQ = queries.find((q) => q.sql.includes('FROM knowledge_edge'))!;
    expect(edgeQ.sql).toContain('invalidatedAt IS NONE');
    expect(edgeQ.sql).toContain('userId IS NONE OR userId = $u');
    const rels = ctx!.facts.filter((f) => f.edge);
    // Handles continue the fact series; the known side anchors each line
    // (an in-edge to a known entity reads from its subject).
    expect(
      rels.map((f) => `${f.handle}:${f.entityHandle}:${f.edge}:${f.predicate}:${f.object}`),
    ).toEqual(['m2:e1:in:covers_for:Pedro Lima', 'm3:e1:out:works_at:RK Imóveis']);
    expect(rels[0]?.id).toBe('knowledge_edge:x2');
    expect(rels[0]?.since).toBe('2026-09-17');
  });

  it('shows only what was said by the text: before, or the saidBy a group reads up to', async () => {
    const { svc, queries } = make();
    await svc.build({ companyId: 'co', text: 'current', before: '2026-03-01T00:00:00.000Z' });
    const factQ = () => queries.filter((q) => q.sql.includes('FROM knowledge_fact')).at(-1)!;
    const edgeQ = () => queries.filter((q) => q.sql.includes('FROM knowledge_edge')).at(-1)!;
    // Said = the occurrence of the document it was read from, else the write.
    expect(factQ().sql).toContain(
      '((IF source.documentId != NONE THEN type::record(source.documentId).occurredAt END) ?? recordedAt) <= type::datetime($said)',
    );
    expect(edgeQ().sql).toContain('?? createdAt) <= type::datetime($said)');
    expect(factQ().params?.said).toBe('2026-03-01T00:00:00.000Z');
    expect(edgeQ().params?.said).toBe('2026-03-01T00:00:00.000Z');
    await svc.build({
      companyId: 'co',
      text: 'current',
      before: '2026-03-01T00:00:00.000Z',
      saidBy: new Date('2026-03-02T00:00:00.000Z'),
    });
    expect(factQ().params?.said).toBe('2026-03-02T00:00:00.000Z');
    // A live read without a cutoff shows everything, as before.
    await svc.build({ companyId: 'co', text: 'current' });
    expect(factQ().sql).not.toContain('$said');
    expect(edgeQ().sql).not.toContain('$said');
  });

  it('shows what the user is linked to and finds a short mention of a longer name', async () => {
    const { svc } = make({ own: 'knowledge_entity:me' });
    const linked = await svc.build({ companyId: 'co', text: 'current', userId: 'u1' });
    // The user, the turn's own name (Rui), then what the user is linked to.
    expect(linked?.entities.map((e) => e.id)).toEqual([
      'knowledge_entity:me',
      'knowledge_entity:rui',
      'knowledge_entity:laptop',
    ]);
  });

  it('a name the whole-name ladder misses is looked up as part of a longer name', async () => {
    const { svc, entities } = make();
    entities.resolveExistingByNamePart.mockImplementation(async () => 'knowledge_entity:rk');
    const ctx = await svc.build({ companyId: 'co', text: 'sold the Ninja' });
    expect(entities.resolveExistingByNamePart).toHaveBeenCalledWith(
      expect.anything(),
      { name: 'Ninja' },
      { userId: undefined },
    );
    expect(ctx?.entities.map((e) => e.id)).toContain('knowledge_entity:rk');
  });

  it('without NER, the known names the text spells out are looked up — whole, or the name word it uses', async () => {
    const { svc, lookups, queries } = make();
    // The NER answers nothing for this text; a document carries no participants.
    await svc.build({
      companyId: 'co',
      text: 'Rui says the ThinkPad X1 broke. Nothing of Old here.',
    });
    const gazetteer = queries.find((q) => q.sql.includes('@1,OR@'))!;
    expect(gazetteer.sql).toContain('mergedInto IS NONE');
    expect(gazetteer.sql).toContain('userId IS NONE');
    // "ThinkPad X1" is spelled out whole; of "Rui Almeida" the text uses "Rui";
    // "RK Imóveis" shares no word with the text.
    expect(lookups).toEqual(expect.arrayContaining(['ThinkPad X1', 'Rui']));
    expect(lookups).not.toContain('Rui Almeida');
    expect(lookups).not.toContain('RK Imóveis');
  });

  it("a user-scoped turn reads tenant names and its own, never another user's", async () => {
    const { svc, queries } = make();
    await svc.build({ companyId: 'co', text: 'Rui called', userId: 'u1' });
    const gazetteer = queries.find((q) => q.sql.includes('@1,OR@'))!;
    expect(gazetteer.sql).toContain('(userId IS NONE OR userId = $u)');
    expect(gazetteer.params?.u).toBe('u1');
  });

  it('each known entity shows the facts most relevant to the turn beside its newest, read per entity', async () => {
    const { svc, queries } = make();
    await svc.build({ companyId: 'co', text: 'turn two', conversationId: 'conv' });
    const factReads = queries.filter((q) => q.sql.includes('FROM knowledge_fact'));
    const sql = factReads.map((q) => q.sql).join('\n');
    // Relevance (BM25, OR over the turn's words) and recency, per entity —
    // never one LIMIT shared by all of them.
    expect(sql).toContain('searchHaystack @1,OR@ $text');
    expect(sql).toContain('entityId = $e0');
    expect(sql).not.toContain('entityId IN $ids');
    expect(factReads.some((q) => q.params?.text === 'turn two')).toBe(true);
  });

  it("the relevance query is the turn's distinct words, so a word the batch repeats does not outweigh a rare one", async () => {
    const { svc, queries } = make();
    await svc.build({
      companyId: 'co',
      text: 'Guests, guests, GUESTS! I am no longer afraid of snakes. Guests love it.',
      conversationId: 'conv',
    });
    const factRead = queries.find((q) => q.sql.includes('searchHaystack @1,OR@ $text'));
    expect(factRead?.params?.text).toBe('guests i am no longer afraid of snakes love it');
  });

  it('inUse: asks about the entities the text names — never the user — and reads either signal', async () => {
    const { svc, queries, users } = make({ own: 'knowledge_entity:me' });
    // 'current' names Rui (NER) → knowledge_entity:rui; the store answers
    // nothing for the in-use query → not in use.
    expect(await svc.inUse({ companyId: 'co', text: 'current', userId: 'u1' })).toBe(false);
    const q = queries.find((x) => x.sql.includes('FROM memory_outcome_stat'))!;
    expect(q.sql).toContain("status = 'competing'");
    expect(q.sql).toContain('expectedUntil > time::now()');
    expect(q.sql).toContain('verifiedUseCount + confirmedCount > 0');
    expect((q.params?.ids as unknown[]).map(String)).toEqual(['knowledge_entity:rui']);
    expect(users.lookup).not.toHaveBeenCalled();
    // A text naming nothing known asks no in-use question (the gazetteer
    // read that finds no name is the only query).
    const inUseQueries = () => queries.filter((x) => x.sql.includes('FROM memory_outcome_stat'));
    const before = inUseQueries().length;
    expect(await svc.inUse({ companyId: 'co', text: 'nothing named' })).toBe(false);
    expect(inUseQueries().length).toBe(before);
  });

  it("the user's own entity is known first on every turn of theirs, resolved by key", async () => {
    const { svc, users, lookups } = make({ own: 'knowledge_entity:rk' });
    const ctx = await svc.build({ companyId: 'co', text: 'current', userId: 'u1' });
    expect(users.lookup).toHaveBeenCalledWith(expect.anything(), 'u1');
    // rk is the user's entity here: it leads, the turn's own name (Rui)
    // follows, then what the user is linked to.
    expect(ctx?.entities.map((e) => `${e.handle}:${e.id}`)).toEqual([
      'e1:knowledge_entity:rk',
      'e2:knowledge_entity:rui',
      'e3:knowledge_entity:laptop',
    ]);
    // The name lookups are unchanged — the pin is additional, not a lookup.
    expect(lookups).toEqual(['Rui']);
    // No user → no pin, no read.
    const anon = make({ own: 'knowledge_entity:rk' });
    await anon.svc.build({ companyId: 'co', text: 'current' });
    expect(anon.users.lookup).not.toHaveBeenCalled();
  });

  it('caches the vocabulary per tenant, never an empty one, and re-reads after a commit', async () => {
    const { svc, queries } = make({ predicates: [] });
    const args = { companyId: 'co', text: 'x', occurredAt: '2026-09-16T00:00:00Z' };
    await svc.build(args);
    await svc.build(args);
    expect(queries.filter((q) => q.sql.includes('GROUP BY predicate'))).toHaveLength(2);
    const full = make();
    const reads = () => full.queries.filter((q) => q.sql.includes('GROUP BY predicate')).length;
    await full.svc.build(args);
    await full.svc.build(args);
    expect(reads()).toBe(1);
    // A commit on the tenant moves its vocabulary — with or without a conversation.
    full.svc.remember('co', undefined, []);
    await full.svc.build(args);
    expect(reads()).toBe(2);
    full.svc.remember('other', 'conv', ['knowledge_entity:rk']);
    await full.svc.build(args);
    expect(reads()).toBe(2);
  });

  it('degrades to the date alone when the store fails, and to nothing without a date', async () => {
    const { svc } = make({ fail: true });
    expect(
      await svc.build({ companyId: 'co', text: 'x', occurredAt: new Date('2026-09-16T00:00:00Z') }),
    ).toEqual({
      occurredAt: '2026-09-16T00:00:00.000Z',
      recentTurns: [],
      entities: [],
      facts: [],
      predicates: [],
    });
    expect(await svc.build({ companyId: 'co', text: 'x' })).toBeUndefined();
  });

  it('skips the conversation read without a conversationId and the NER when it is not ready', async () => {
    const { svc, queries, ner, lookups } = make();
    (ner as { isReady: () => boolean }).isReady = () => false;
    const ctx = await svc.build({ companyId: 'co', text: 'current', participants: ['RK Imóveis'] });
    expect(queries.some((q) => q.sql.includes('FROM episode'))).toBe(false);
    expect(lookups).toEqual(['RK Imóveis']);
    expect(ctx?.entities.map((e) => e.name)).toEqual(['RK Imóveis']);
  });
});

describe("MemoryContextService.remember — the conversation's last subjects", () => {
  it('a remembered entity joins the context after the named ones; other conversations are untouched', async () => {
    const { svc, lookups } = make();
    svc.remember('co', 'conv', ['knowledge_entity:rk']);
    svc.remember('co', 'other', ['knowledge_entity:rui']);
    const ctx = await svc.build({ companyId: 'co', text: 'current', conversationId: 'conv' });
    // NER found "Rui" (from the turn) → rui first, then the remembered rk.
    expect(lookups).toContain('Rui');
    expect(ctx?.entities.map((e) => e.name)).toEqual(['Rui Almeida', 'RK Imóveis']);
    const none = await svc.build({ companyId: 'co', text: 'nothing', conversationId: 'fresh' });
    expect(none?.entities).toEqual([]);
  });

  it('keeps the latest ids first, bounded per conversation, and ignores empty input', () => {
    const { svc } = make();
    svc.remember('co', 'conv', ['a']);
    svc.remember('co', 'conv', ['b', 'a']);
    svc.remember('co', undefined, ['z']);
    svc.remember('co', 'conv', []);
    expect(
      (svc as unknown as { conversationEntities: Map<string, string[]> }).conversationEntities.get(
        'co|conv',
      ),
    ).toEqual(['b', 'a']);
  });
});

describe('newestEdges — the two indexed halves of the own-entity read, merged', () => {
  const e = (id: string, createdAt: string) => ({ id, createdAt, in: 'a', out: 'b' });

  it('keeps the k newest across both halves, each edge once', () => {
    const rows = [
      e('knowledge_edge:1', '2026-01-03T00:00:00Z'),
      e('knowledge_edge:2', '2026-01-01T00:00:00Z'),
      e('knowledge_edge:3', '2026-01-04T00:00:00Z'),
      e('knowledge_edge:1', '2026-01-03T00:00:00Z'), // a self-loop is in both halves
    ];
    expect(newestEdges(rows, 2).map((r) => r.id)).toEqual(['knowledge_edge:3', 'knowledge_edge:1']);
  });

  it('breaks createdAt ties by id descending, the index order', () => {
    const t = '2026-01-01T00:00:00Z';
    const rows = [e('knowledge_edge:a', t), e('knowledge_edge:c', t), e('knowledge_edge:b', t)];
    expect(newestEdges(rows, 3).map((r) => r.id)).toEqual([
      'knowledge_edge:c',
      'knowledge_edge:b',
      'knowledge_edge:a',
    ]);
  });
});

describe('the own-entity edge read', () => {
  it('asks each side on its own (in, then out), never the OR', async () => {
    const { svc, queries } = make({ own: 'knowledge_entity:me' });
    await svc.build({ companyId: 'co', text: 'current', userId: 'u1' });
    const q = queries.find((x) => x.sql.includes('in = $own'))!;
    expect(q.sql).toContain('WHERE out = $own');
    expect(q.sql).not.toContain('OR out = $own');
    expect(q.sql).toContain('ORDER BY createdAt DESC LIMIT $k');
  });
});
