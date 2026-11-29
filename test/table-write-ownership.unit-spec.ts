/**
 * Table write-ownership gate (#999, gate 2). A table's invariants live in
 * the module that owns it: `knowledge_fact` writes go through facts/ and
 * ingest/ so supersede, COMPETING, provenance and the embedding space are
 * stamped; a `CREATE knowledge_fact` from compaction/ or policy/ skips all
 * of that. The 2026-11-29 audit found knowledge_fact written by 8 top-level
 * modules, and knowledge_edge / knowledge_entity the same way.
 *
 * test/golden/table-write-ownership.golden.json maps every table defined in
 * src/db/migrations/ to the src/ directories that issue CREATE, UPDATE,
 * UPSERT, DELETE, INSERT INTO or RELATE on it today. The map only shrinks:
 * a directory writing a table it is not listed for fails, and a listed
 * directory that stopped writing fails until the golden is tightened.
 * Follow-up: one fact-write repository in facts/, and the foreign writers
 * of the three knowledge tables call it.
 *
 * Detection reads SurrealQL in string and template literals (never
 * comments) and names a table only when it is spelled: `UPDATE $id` or
 * `UPDATE ${table}` cannot be attributed and is not counted.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type CountGolden,
  diffCounts,
  literalsOf,
  readGolden,
  repoPath,
  ROOT,
  shrinkOnlyMessage,
  sortedRecord,
  SRC_FILES,
  topDir,
} from './source-scan';
import { splitStatements } from './surql-statements';

const SPEC = 'table-write-ownership';
const GOLDEN = 'table-write-ownership.golden.json';

/** The canonical owners of the knowledge tables; everyone else listed is allowlisted debt. */
const OWNERS: Record<string, string[]> = {
  knowledge_fact: ['facts', 'ingest'],
  knowledge_edge: ['entities', 'ingest'],
  knowledge_entity: ['entities', 'ingest'],
};

const MIGRATIONS = join(ROOT, 'src', 'db', 'migrations');

/** Every table a migration defines. */
function definedTables(): Set<string> {
  const tables = new Set<string>();
  for (const name of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.surql'))) {
    for (const stmt of splitStatements(readFileSync(join(MIGRATIONS, name), 'utf8'))) {
      const m = /^DEFINE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+|OVERWRITE\s+)?(\w+)/i.exec(stmt.masked);
      if (m) tables.add(m[1]!);
    }
  }
  return tables;
}

const TARGET = String.raw`(?:ONLY\s+)?(?:FROM\s+)?(?:type::(?:thing|record|table)\(\s*['"])?([a-z_][a-z0-9_]*)`;
const WRITE_RES = [
  new RegExp(String.raw`\b(?:CREATE|UPDATE|UPSERT|DELETE)\s+${TARGET}`, 'g'),
  new RegExp(String.raw`\bINSERT\s+(?:RELATION\s+)?(?:IGNORE\s+)?INTO\s+${TARGET}`, 'g'),
  /\bRELATE\b[^;]*?->\s*([a-z_][a-z0-9_]*)\s*->/g,
];

/** Tables one SurrealQL literal writes, by name. */
function writtenTables(text: string, tables: Set<string>): string[] {
  const out: string[] = [];
  for (const re of WRITE_RES) {
    for (const m of text.matchAll(re)) if (tables.has(m[1]!)) out.push(m[1]!);
  }
  return out;
}

function currentWriters(): { owners: Record<string, string[]>; sites: Map<string, string[]> } {
  const tables = definedTables();
  const writers = new Map<string, Set<string>>();
  const sites = new Map<string, string[]>();
  for (const abs of SRC_FILES) {
    const file = repoPath(abs);
    const dir = topDir(file) ?? '(root)';
    for (const lit of literalsOf(abs)) {
      for (const table of writtenTables(lit.text, tables)) {
        writers.set(table, (writers.get(table) ?? new Set()).add(dir));
        const key = `${table} ← ${dir}`;
        sites.set(key, [...(sites.get(key) ?? []), `${file}:${lit.line}`]);
      }
    }
  }
  const owners = sortedRecord([...writers].map(([t, d]): [string, string[]] => [t, [...d].sort()]));
  return { owners, sites };
}

const pairs = (map: Record<string, string[]>): CountGolden =>
  Object.fromEntries(
    Object.entries(map).flatMap(([t, dirs]) =>
      dirs.map((d): [string, number] => [`${t} ← ${d}`, 1]),
    ),
  );

describe(SPEC, () => {
  it('no directory writes a table it is not listed for', () => {
    const { owners, sites } = currentWriters();
    const golden = readGolden<Record<string, string[]>>(GOLDEN, owners);
    const diff = diffCounts(pairs(owners), pairs(golden));
    diff.grown = diff.grown.map((entry) => {
      const key = entry.replace(/ \(new: \d+\)$/, '');
      return `${key} at ${[...new Set(sites.get(key))].join(', ')}`;
    });
    const message = shrinkOnlyMessage({
      gate: 'Table write-ownership gate',
      spec: SPEC,
      golden: GOLDEN,
      diff,
      fix:
        "Write the table through its owner's service instead of issuing the statement " +
        'yourself: inject the owning module (facts/ and ingest/ for knowledge_fact, entities/ and ' +
        'ingest/ for knowledge_edge and knowledge_entity, the listed directory ' +
        'for any other table) and call its write method, so its invariants (supersede, ' +
        'COMPETING, provenance, embedding space, the GDPR cascade) hold. A new table you ' +
        'define gets its first writer with a golden entry, reviewed like any growth.',
    });
    if (message) throw new Error(message);
  });

  it('the canonical owners of the knowledge tables are among their writers', () => {
    const golden = readGolden<Record<string, string[]>>(GOLDEN, currentWriters().owners);
    for (const [table, dirs] of Object.entries(OWNERS)) {
      expect({ table, owners: dirs.filter((d) => golden[table]?.includes(d)) }).toEqual({
        table,
        owners: dirs,
      });
    }
  });

  it('the detector reads the write forms and ignores reads', () => {
    const t = new Set(['knowledge_fact', 'knowledge_edge', 'knowledge_entity']);
    expect(writtenTables('CREATE knowledge_fact CONTENT $c', t)).toEqual(['knowledge_fact']);
    expect(writtenTables("UPDATE type::thing('knowledge_fact', $id) SET x = 1", t)).toEqual([
      'knowledge_fact',
    ]);
    expect(writtenTables('DELETE FROM knowledge_edge WHERE in = $e', t)).toEqual([
      'knowledge_edge',
    ]);
    expect(writtenTables('INSERT INTO knowledge_entity $rows', t)).toEqual(['knowledge_entity']);
    expect(writtenTables('RELATE $a->knowledge_edge->$b CONTENT $c', t)).toEqual([
      'knowledge_edge',
    ]);
    expect(writtenTables('SELECT * FROM knowledge_fact WHERE id = $id', t)).toEqual([]);
    expect(writtenTables('UPDATE $id SET x = 1', t)).toEqual([]);
  });
});
