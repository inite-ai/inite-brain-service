import type { ModelServiceClient } from '../ai/model-service/model-service.client';

/**
 * What workspace_status says about the model host's per-model state. The
 * capability probe counts an idle-unloaded embedder as serving (it is:
 * the next call loads it), so `serverModels` said "ok" while every first
 * query after an idle spell searched lexical-only for ~20 s and came back
 * `degraded: ['vector_leg']` (co_admin, 10.12). This names the state the
 * agent will actually meet.
 */
export type ModelReadState = 'warm' | 'loading' | 'cold' | 'failed' | 'unknown';

export interface ModelHostState {
  embed: ModelReadState;
  rerank: ModelReadState;
  note?: string;
}

const NOTE =
  'A cold or loading model is being loaded now (this session started it); until it is warm, ' +
  'a search answers lexical-only and says degraded: ["vector_leg"] — ask again in ~30 s.';

function stateOf(models: ModelServiceClient, kind: 'embed' | 'rerank'): ModelReadState {
  const s = models.status(kind);
  if (!s?.enabled) return 'unknown';
  if (s.loading) return 'loading';
  if (s.state === 'failed') return 'failed';
  if (s.state === 'warm' || (s.state === undefined && s.ready)) return 'warm';
  return 'cold';
}

/** Null when this deployment has no model host (models run in-process). */
export function modelHostState(models: ModelServiceClient | undefined): ModelHostState | null {
  if (!models?.url) return null;
  const embed = stateOf(models, 'embed');
  const rerank = stateOf(models, 'rerank');
  const notWarm = [embed, rerank].some((s) => s === 'cold' || s === 'loading');
  return { embed, rerank, ...(notWarm ? { note: NOTE } : {}) };
}
