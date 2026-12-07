import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type OpenAI from 'openai';
import {
  chatCallParams,
  chatModel,
  createOpenAiClientOrThrow,
  offlineServiceTier,
} from '../ai/openai-client';
import { CLIENT_DISTILL_SCHEMA, CLIENT_DISTILL_SYSTEM } from './client-strategy';

/**
 * The server model behind the client strategy distill pass (#1059): one
 * structured call per experience cluster. Its own file so the spend
 * ledger (llm-usage-ledger.ts, which labels a call by the source file
 * that made it) shows the pass as its own site, and so a test swaps the
 * model without touching the pass. The client is built on first use: a
 * deployment with no model key (harness mode) never needs one.
 *
 * Every call runs inside the tenant's context (the distill service wraps
 * it in runWithTenant), so a harness or no-plan tenant is refused before
 * the network and the tenant's daily budget is charged.
 */
@Injectable()
export class ClientStrategyModelService {
  private client: OpenAI | undefined;

  constructor(private readonly config: ConfigService) {}

  /** The model's reply to one cluster's prompt, parsed as JSON; null when unparseable. */
  async distill(userContent: string): Promise<unknown> {
    this.client ??= createOpenAiClientOrThrow(this.config);
    const model = chatModel(this.config);
    const res = await this.client.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: CLIENT_DISTILL_SYSTEM },
        { role: 'user', content: userContent },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'client_strategies', strict: true, schema: CLIENT_DISTILL_SCHEMA },
      },
      ...chatCallParams(model, { tier: offlineServiceTier(), temperature: 0, visibleCap: 900 }),
    });
    const raw = res.choices?.[0]?.message?.content;
    try {
      return JSON.parse(raw ?? 'null') as unknown;
    } catch {
      return null;
    }
  }
}
