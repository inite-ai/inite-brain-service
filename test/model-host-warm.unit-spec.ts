import { ModelServiceClient } from '../src/ai/model-service/model-service.client';
import type { ModelStatus } from '../src/ai/model-service/model-service.protocol';
import { modelHostState } from '../src/mcp/model-host-state';

/**
 * The model host unloads an idle embedder after 30 min; the first query
 * after that searched lexical-only while it loaded, and workspace_status
 * still said "ok". Now a session start warms the models, and the status
 * names the state the agent will meet.
 */

type Fake = Pick<ModelServiceClient, 'status' | 'url' | 'warm'> & { posts: string[] };

function client(states: Partial<Record<'embed' | 'rerank', Partial<ModelStatus>>>): Fake {
  const real = Object.create(ModelServiceClient.prototype) as ModelServiceClient & {
    posts: string[];
  };
  const posts: string[] = [];
  Object.assign(real, {
    posts,
    warmedAt: new Map(),
    baseUrl: 'http://models',
    status: (kind: 'embed' | 'rerank') =>
      states[kind] ? ({ enabled: true, ready: false, ...states[kind] } as ModelStatus) : null,
    post: (path: string) => {
      posts.push(path);
      return Promise.resolve({});
    },
  });
  Object.defineProperty(real, 'url', { get: () => 'http://models' });
  return real;
}

describe('model host warm-up at session start', () => {
  it('warms only the cold models, once per window', () => {
    const c = client({ embed: { state: 'cold' }, rerank: { state: 'warm', ready: true } });
    c.warm(['embed', 'rerank']);
    c.warm(['embed', 'rerank']);
    expect(c.posts).toEqual(['/internal/embed/warm']);
  });

  it('leaves a model that is already loading alone', () => {
    const c = client({ embed: { state: 'cold', loading: true } });
    c.warm(['embed']);
    expect(c.posts).toEqual([]);
  });
});

describe('modelHostState', () => {
  it('names a cold embedder instead of calling it ok', () => {
    const s = modelHostState(
      client({ embed: { state: 'cold' }, rerank: { state: 'warm', ready: true } }) as never,
    );
    expect(s).toMatchObject({ embed: 'cold', rerank: 'warm' });
    expect(s?.note).toContain('lexical-only');
  });

  it('says nothing extra when both are warm', () => {
    const s = modelHostState(
      client({
        embed: { state: 'warm', ready: true },
        rerank: { state: 'warm', ready: true },
      }) as never,
    );
    expect(s).toEqual({ embed: 'warm', rerank: 'warm' });
  });

  it('reports loading and failed as such', () => {
    const s = modelHostState(
      client({ embed: { state: 'cold', loading: true }, rerank: { state: 'failed' } }) as never,
    );
    expect(s).toMatchObject({ embed: 'loading', rerank: 'failed' });
  });

  it('is absent without a model host', () => {
    expect(modelHostState(undefined)).toBeNull();
  });
});
