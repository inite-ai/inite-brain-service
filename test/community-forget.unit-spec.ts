import type { Surreal } from 'surrealdb';
import type { TxBuilder } from '../src/db/surreal.service';
import { addCommunityForgetLeg, forgetCommunitiesOf } from '../src/communities/community-forget';

/**
 * #1101: forgetting an entity or a user takes the communities that
 * summarised them, whole, by pre-collected ids (the 3.2.4 indexed-DELETE
 * no-op), and drops the build signature so the next pass rebuilds.
 */

function recordingTx(): { tx: TxBuilder; statements: string[] } {
  const statements: string[] = [];
  const tx = {
    add: (s: string) => {
      statements.push(s);
      return tx;
    },
    bind: () => tx,
  } as unknown as TxBuilder;
  return { tx, statements };
}

describe('addCommunityForgetLeg', () => {
  it('collects the communities holding $ent, then deletes members and communities by id', () => {
    const { tx, statements } = recordingTx();
    addCommunityForgetLeg(tx);
    expect(statements[0]).toContain('SELECT VALUE in FROM community_member WHERE out = $ent');
    expect(statements[1]).toContain('WHERE in INSIDE $communityIds');
    expect(statements[2]).toBe('DELETE $communityMemberIds');
    expect(statements[3]).toContain('DELETE $communityIds');
    expect(statements[4]).toBe('DELETE community_build_state');
  });

  it('never deletes community rows through a WHERE (the 3.2.4 planner no-op)', () => {
    const { tx, statements } = recordingTx();
    addCommunityForgetLeg(tx);
    for (const s of statements.filter((x) => /\bDELETE\b/.test(x))) {
      expect(s).not.toMatch(/DELETE community_(member|node)\b.*WHERE/);
    }
  });
});

describe('forgetCommunitiesOf', () => {
  const fakeDb = (deleted: unknown[]) => {
    const calls: string[] = [];
    const db = {
      query: jest.fn((sql: string) => {
        calls.push(sql);
        return Promise.resolve([undefined, undefined, undefined, deleted]);
      }),
    } as unknown as Pick<Surreal, 'query'>;
    return { db, calls };
  };

  it('deletes the communities holding the entities and resets the build signature', async () => {
    const { db, calls } = fakeDb([{ id: 'community_node:a' }, { id: 'community_node:b' }]);
    await expect(forgetCommunitiesOf(db, ['knowledge_entity:x'])).resolves.toBe(2);
    expect(calls[0]).toContain('WHERE out INSIDE $ents');
    expect(calls[0]).toContain('DELETE $communityIds');
    expect(calls[1]).toBe('DELETE community_build_state');
  });

  it('leaves the build signature alone when no community held them', async () => {
    const { db, calls } = fakeDb([]);
    await expect(forgetCommunitiesOf(db, ['knowledge_entity:x'])).resolves.toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('asks nothing when there are no entities', async () => {
    const { db, calls } = fakeDb([]);
    await expect(forgetCommunitiesOf(db, [])).resolves.toBe(0);
    expect(calls).toHaveLength(0);
  });
});
