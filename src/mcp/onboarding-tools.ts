import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { WorkspaceStatusService } from './workspace-status.service';
import { asStructuredContent } from './structured';
import { serverModelsStatus } from '../ai/provider-health';
import type { ModelServiceClient } from '../ai/model-service/model-service.client';
import { modelHostState, type ModelHostState } from './model-host-state';

const withModelHost = (m: ModelHostState | null): { modelHost?: ModelHostState } =>
  m ? { modelHost: m } : {};

export interface OnboardingToolDeps {
  workspaceStatus: WorkspaceStatusService;
  /** The model host, when there is one: its per-model state is reported. */
  models?: ModelServiceClient | undefined;
}

export interface OnboardingToolContext {
  companyId: string;
  scopes: readonly string[];
  userId?: string;
  /** Whether the workspace already has a name — decides if rename is offered. */
  named: boolean;
}

/**
 * The two tools an agent needs in the minutes after a connection works.
 *
 * OAuth (or a pasted key) gets an agent as far as "I can call brain".
 * It leaves the person with a workspace whose name is a hash, memory
 * that is empty, and no way to tell whether that is the finished state.
 * These close that gap inside the conversation the person is already
 * having, instead of sending them to a dashboard.
 *
 * `rename_workspace` is registered ONLY while the workspace is unnamed,
 * so it disappears the moment it has been used. That is deliberate:
 * every tool costs context on every request for every user, and an
 * onboarding step that is done should stop being paid for. The status
 * tool stays — "what am I connected to" is a question with no expiry.
 */
export function registerOnboardingTools(opts: {
  server: McpServer;
  ctx: OnboardingToolContext;
  deps: OnboardingToolDeps;
}): void {
  const { server, ctx, deps } = opts;

  server.registerTool(
    'workspace_status',
    {
      title: 'What this connection is attached to, and what is left to set up',
      description:
        'The tenant this credential writes to (companyId, its display name, whether it is a personal workspace), what is already in its memory (entities, active facts, facts recorded in the last 7 days), how many Domain Packs are installed, for a user-bound connection who the user is in this memory (`user.name` — the name the memory has learned from them, null until it has), and `nextSteps` — the setup actions that would actually change something, derived from that state rather than a stored checklist (including asking the user how to address them, once, and recording it). Also `serverModels`: whether the server\'s own models (embeddings, chat) are available right now, with a notice when they are not; `modelHost`: whether the embedder and reranker are warm, loading or cold. Answers "which workspace am I writing to?" and explains why memory answers may look emptier than expected.',
      inputSchema: {},
    },
    async () => {
      const input: Parameters<WorkspaceStatusService['status']>[0] = {
        companyId: ctx.companyId,
        scopes: ctx.scopes,
      };
      if (ctx.userId !== undefined) input.userId = ctx.userId;
      // #945: whether the server's own models answer right now, beside
      // the tenant's state — a memory that looks empty may be an embedder
      // the provider refused.
      const out = {
        ...(await deps.workspaceStatus.status(input)),
        serverModels: serverModelsStatus(input.companyId),
        // Which models are loaded right now (seen on co_admin, 10.12): an
        // idle-unloaded embedder is "available" yet the next query is
        // lexical-only while it loads.
        ...withModelHost(modelHostState(deps.models)),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(out) }],
        structuredContent: asStructuredContent(out),
      };
    },
  );

  if (ctx.named || !ctx.scopes.includes('brain:write')) return;

  server.registerTool(
    'rename_workspace',
    {
      title: 'Give this workspace a name',
      description:
        'Set the human name for the tenant this credential writes to — what every brain surface shows instead of the raw companyId. Offered only while the workspace is unnamed, and it stops being offered once it has one; renaming again is an operator action. This names the MEMORY workspace, not the organisation in the identity provider: other products keep their own name for the same tenant.',
      inputSchema: {
        name: z
          .string()
          .min(1)
          .max(80)
          .describe('What to call this workspace, 1-80 characters (e.g. "Acme support memory")'),
      },
    },
    async (args) => {
      const displayName = await deps.workspaceStatus.rename(ctx.companyId, args.name);
      const out = { companyId: ctx.companyId, displayName };
      return {
        content: [{ type: 'text', text: `Workspace ${ctx.companyId} is now "${displayName}".` }],
        structuredContent: asStructuredContent(out),
      };
    },
  );
}
