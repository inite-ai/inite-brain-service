/**
 * The model a synthesis runs on is paid for with the platform's provider
 * key, so a tenant's request does not choose it.
 */
import { MultiHopController } from '../src/multi-hop/multi-hop.controller';
import { withOperatorModelOnly } from '../src/synthesize/operator-model';
import { SynthesizeController } from '../src/synthesize/synthesize.controller';
import type { SynthesizeDto } from '../src/synthesize/dto/synthesize.dto';

const body = (): SynthesizeDto =>
  ({ query: 'what changed?', synthesisModel: 'some/expensive-model' }) as SynthesizeDto;

describe('withOperatorModelOnly', () => {
  it("drops a tenant's model choice and keeps the rest of the request", () => {
    const out = withOperatorModelOnly(body(), false);
    expect(out.synthesisModel).toBeUndefined();
    expect('synthesisModel' in out).toBe(false);
    expect(out.query).toBe('what changed?');
  });

  it("keeps the operator's model choice", () => {
    expect(withOperatorModelOnly(body(), true).synthesisModel).toBe('some/expensive-model');
  });
});

describe('POST /v1/synthesize', () => {
  const seen: SynthesizeDto[] = [];
  const controller = new SynthesizeController({
    synthesize: async (args: { dto: SynthesizeDto }) => {
      seen.push(args.dto);
      return {};
    },
  } as never);
  const req = (platformOperator?: boolean) =>
    ({
      brainAuth: {
        companyId: 'co_x',
        scopes: ['brain:read', 'brain:admin'],
        keyHash: 'h',
        ...(platformOperator ? { platformOperator } : {}),
      },
    }) as never;

  it("answers a tenant on the deployment's model, whatever scope it holds", async () => {
    await controller.run(req(), body());
    expect(seen.at(-1)!.synthesisModel).toBeUndefined();
  });

  it('lets the platform operator name the model', async () => {
    await controller.run(req(true), body());
    expect(seen.at(-1)!.synthesisModel).toBe('some/expensive-model');
  });
});

describe('POST /v1/search/multi-hop', () => {
  const seen: Array<{ synthesisModel?: string }> = [];
  const controller = new MultiHopController({
    run: async (args: { dto: { synthesisModel?: string } }) => {
      seen.push(args.dto);
      return {};
    },
  } as never);
  const req = (platformOperator: boolean) =>
    ({
      brainAuth: {
        companyId: 'co_x',
        scopes: ['brain:read'],
        keyHash: 'h',
        ...(platformOperator ? { platformOperator } : {}),
      },
    }) as never;

  it("hands the synthesis it runs no model of the tenant's choosing", async () => {
    await controller.run(req(false), body() as never);
    expect(seen.at(-1)!.synthesisModel).toBeUndefined();
    await controller.run(req(true), body() as never);
    expect(seen.at(-1)!.synthesisModel).toBe('some/expensive-model');
  });
});
