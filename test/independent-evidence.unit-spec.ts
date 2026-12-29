import { independent, requiresRoots } from '../src/strategy/independent-evidence';

const agentRole = 'ev1.s.' + 'f'.repeat(32);
const lesson = { agentRole, sourceExperienceIds: ['a', 'b'], textExperienceIds: ['a', 'b'] };
const source = (id: string, root: string) => ({
  id,
  agentRole,
  verifiedRef: 'ev1:s:' + 'f'.repeat(32) + ':' + root.repeat(32),
  outcome: 'success',
});
const evidence = () =>
  new Map([
    ['a', source('a', 'a')],
    ['b', source('b', 'b')],
    ['c', source('c', 'c')],
  ]);

it('counts originating sources, never copies, summaries, or partial labels', () => {
  const records = evidence();
  expect(independent(lesson, records)).toBe(true);
  expect(independent(lesson, records, 'a')).toBe(false);
  expect(independent(lesson, records, 'c')).toBe(true);
  expect(independent({ ...lesson, nContradict: 1 }, records)).toBe(false);
  expect(independent({ ...lesson, textExperienceIds: ['a', 'missing'] }, records)).toBe(false);
  for (const change of [
    { verifiedRef: 'summary:1' },
    { outcome: 'partial' },
    { userId: 'untrusted' },
    { agentRole: 'another' },
    source('b', 'a'),
  ]) {
    records.set('b', { ...source('b', 'b'), ...change });
    expect(independent(lesson, records)).toBe(false);
  }
  records.delete('b');
  expect(independent(lesson, records)).toBe(false);
});

it('keeps independent full UTC days within one product and measurement', () => {
  const role = 'ev1.d.' + 'a'.repeat(32);
  expect(requiresRoots(role)).toBe(true);

  expect(requiresRoots('coder')).toBe(false);
  const rows = evidence();
  const probe = (id: string, ref: string) => ({
    ...source(id, id),
    agentRole: role,
    verifiedRef: 'ev1:d:' + ref,
  });
  rows.set('a', probe('a', 'a'.repeat(32) + ':2025-02-01'));
  for (const invalid of [
    'a'.repeat(32) + ':2025-02-01',
    'a'.repeat(32) + ':2025-02-30',
    'a'.repeat(32) + ':2999-01-12',
    'b'.repeat(32) + ':2025-02-02',
    'c'.repeat(32) + ':2025-02-02',
  ]) {
    rows.set('b', probe('b', invalid));
    expect(independent({ ...lesson, agentRole: role }, rows)).toBe(false);
  }
  rows.set('b', probe('b', 'a'.repeat(32) + ':2025-02-02'));
  expect(independent({ ...lesson, agentRole: role }, rows)).toBe(true);
});
