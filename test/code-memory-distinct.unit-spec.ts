import { CodeMemorySearchService } from '../src/code-memory/code-memory-search.service';
import * as policies from '../src/policy/row-filter';
import type { SurrealService } from '../src/db/surreal.service';
import type { EmbedderService } from '../src/ai/embedder.service';

function fact(anchor: string, eventId: string, text = 'Shared rationale') {
  return {
    predicate: 'code_memory__because',
    refs: { code__file: anchor },
    object: text,
    validFrom: '2026-12-14T00:00:00Z',
    score: 0.89,
    source: { recorder: 'import', eventId },
  };
}

async function recall(rows: unknown[], limit = 10) {
  const query = jest.fn((_sql: string, vars: { limit: number }) => [rows.slice(0, vars.limit)]);
  const db = {
    withScopedCompany: (_tenant: string, _scope: unknown, run: CallableFunction) => run({ query }),
  } as unknown as SurrealService;
  const embedder = { embed: async () => [0.1, 0.9] } as unknown as EmbedderService;
  const service = new CodeMemorySearchService(db, embedder);
  return service.recall({ companyId: 'test', scopes: ['brain:read'], query: 'why?', limit });
}

describe('topic recall counts distinct evidence', () => {
  it.each([15, 30])('keeps the next decision after a change spanning %i files', async (n) => {
    const files = Array.from({ length: n }, (_, i) => fact('file-' + i, 'a'));
    const rows = await recall([...files, fact('other', 'b'), fact('last', 'c')], 2);
    expect(rows.map((r) => r.anchor)).toEqual(['file-0', 'other']);
    expect(rows[0]?.otherAnchors).toEqual(files.slice(1).map((f) => f.refs.code__file));
    expect(rows[1]).not.toHaveProperty('otherAnchors');
  });

  it('preserves different events, recorders, times, reasons and untraced facts', async () => {
    const a = fact('file', 'a');
    const rows = await recall([
      a,
      fact('file', 'b'),
      { ...a, source: { ...a.source, recorder: 'other' } },
      { ...a, validFrom: '2026-12-13T00:00:00Z' },
      fact('file', 'a', 'Another reason'),
      { ...a, source: undefined },
      { ...a, source: undefined },
      { ...a, predicate: 'code_memory__invariant' },
      { ...a, predicate: 'code_memory__invariant' },
    ]);
    expect(rows).toHaveLength(9);
  });

  it('never reports an anchor rejected by row policy', async () => {
    const original = policies.makeRowPolicyFilter;
    const spy = jest.spyOn(policies, 'makeRowPolicyFilter').mockImplementation((opts) => {
      const policy = original(opts);
      return { ...policy, filter: (row) => row.id !== 'denied' && policy.filter(row) };
    });
    try {
      const hidden = { ...fact('private', 'a'), id: 'denied' };
      const rows = await recall([hidden, fact('public', 'a'), hidden, fact('another', 'b')], 2);
      expect(rows.map((r) => r.anchor)).toEqual(['public', 'another']);
      expect(rows[0]).not.toHaveProperty('otherAnchors');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not repeat the primary path or duplicate additional paths', async () => {
    const a = fact('file', 'a');
    const rows = await recall([a, a, fact('another', 'a'), fact('another', 'a')]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.otherAnchors).toEqual(['another']);
  });
});
