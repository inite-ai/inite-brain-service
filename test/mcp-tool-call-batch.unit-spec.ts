/**
 * One tool call per MCP request: the route's rate limit counts HTTP
 * requests, so a JSON-RPC batch of tool calls must not pass as one.
 */
import { BadRequestException } from '@nestjs/common';
import { McpController } from '../src/mcp/mcp.controller';
import {
  MAX_TOOL_CALLS_PER_REQUEST,
  exceedsToolCallBatch,
  toolCallCount,
} from '../src/mcp/tool-call-batch';

const call = (name: string, id: number) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: {} },
});

describe('toolCallCount / exceedsToolCallBatch', () => {
  it('counts a single message', () => {
    expect(toolCallCount(call('search_knowledge', 1))).toBe(1);
    expect(toolCallCount({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toBe(0);
    expect(exceedsToolCallBatch(call('search_knowledge', 1))).toBe(false);
  });

  it('lets a batch carry the handshake around one call', () => {
    const body = [
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      call('search_knowledge', 2),
    ];
    expect(toolCallCount(body)).toBe(1);
    expect(exceedsToolCallBatch(body)).toBe(false);
  });

  it('refuses a batch of tool calls', () => {
    const body = Array.from({ length: MAX_TOOL_CALLS_PER_REQUEST + 1 }, (_, i) =>
      call('synthesize', i),
    );
    expect(exceedsToolCallBatch(body)).toBe(true);
  });

  it('is unmoved by a body that is no JSON-RPC at all', () => {
    for (const body of [undefined, null, 'x', 7, [], [null, 'x', 3], {}]) {
      expect(toolCallCount(body)).toBe(0);
    }
  });
});

describe('McpController — a batch of tool calls', () => {
  const body = [call('synthesize', 1), call('synthesize', 2), call('search_multi_hop', 3)];
  const buildServer = jest.fn();
  const buildPublicServer = jest.fn();
  const controller = new McpController({ buildServer, buildPublicServer } as never);
  const auth = { companyId: 'co_x', scopes: ['brain:read'], keyHash: 'h' };

  it('is refused on the per-tenant URL before any server is built', async () => {
    await expect(
      controller.handle({ brainAuth: auth, body, query: {} } as never, {} as never, 'co_x'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(buildServer).not.toHaveBeenCalled();
  });

  it('is refused on the tenant-less URL, signed in or not', async () => {
    for (const mcpAnonymous of [false, true]) {
      await expect(
        controller.handleForCredentialTenant(
          { brainAuth: auth, body, query: {}, mcpAnonymous } as never,
          {} as never,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(buildServer).not.toHaveBeenCalled();
    expect(buildPublicServer).not.toHaveBeenCalled();
  });
});
