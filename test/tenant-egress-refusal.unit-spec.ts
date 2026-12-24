/**
 * What a tenant's admin can make the server connect to.
 *
 * A source connection, a records preview and the mapping assistant all
 * fetch a URL the tenant typed. With the operator's half of the private
 * opt-in off (the default, and nothing a tenant can change: the platform
 * configuration is the operator's), none of them may open a socket to a
 * loopback, private, link-local, carrier-NAT, unspecified or multicast
 * address, however the address is spelled, and the tenant's own
 * `allowPrivate: true` changes nothing. A loopback server stands in for
 * "an internal service": every test asserts it was never reached.
 */
import { promises as dns } from 'node:dns';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { assertPublicHttpUrl, EgressDeniedError } from '../src/common/egress-guard';
import { guardedPost } from '../src/common/pinned-request';
import { CRM_MEMORY_PACK } from '../src/ai/domain-packs';
import type { ConnectorCtx } from '../src/source-plane/connector';
import { RestRecordsConnector } from '../src/source-plane/connectors/rest-records.connector';
import { safeFetch } from '../src/source-plane/connectors/safe-fetch';
import type { CredentialProvider } from '../src/source-plane/oauth/credential-provider';
import { MappingAssistantService } from '../src/source-plane/records/mapping-assistant.service';
import {
  vocabularyOf,
  type RecordsDoorService,
} from '../src/source-plane/records/records-door.service';
import { RecordsPreviewService } from '../src/source-plane/records/records-preview.service';

let internal: Server;
let base: string;
let hits = 0;
const saved: Record<string, string | undefined> = {};
const FLAGS = ['SOURCE_EGRESS_ALLOW_PRIVATE', 'SOURCE_MAPPING_ASSISTANT'];

beforeAll(async () => {
  internal = createServer((req, res) => {
    hits++;
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'https://example.com/elsewhere' }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"results":[]}');
  });
  await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(internal.address() as AddressInfo).port}`;
  for (const k of FLAGS) saved[k] = process.env[k];
});

beforeEach(() => {
  hits = 0;
  delete process.env.SOURCE_EGRESS_ALLOW_PRIVATE;
  process.env.SOURCE_MAPPING_ASSISTANT = '0';
});

afterAll(async () => {
  for (const k of FLAGS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await new Promise<void>((r) => internal.close(() => r()));
});

describe('safeFetch refuses every non-public address class (operator opt-in off)', () => {
  it.each([
    ['loopback', 'https://127.0.0.1/'],
    ['RFC 1918 10/8', 'https://10.0.0.5/'],
    ['RFC 1918 172.16/12 (a Docker bridge)', 'https://172.18.0.2:4000/'],
    ['RFC 1918 192.168/16', 'https://192.168.1.10/'],
    ['link-local metadata', 'https://169.254.169.254/latest/meta-data/'],
    ['carrier-grade NAT', 'https://100.64.0.1/'],
    ['0.0.0.0/8', 'https://0.0.0.0/'],
    ['multicast', 'https://224.0.0.1/'],
    ['IPv6 loopback', 'https://[::1]/'],
    ['IPv6 unique-local', 'https://[fc00::1]/'],
    ['IPv6 link-local', 'https://[fe80::1]/'],
    ['IPv4-mapped private', 'https://[::ffff:172.18.0.2]/'],
    ['IPv4-mapped loopback, hex words', 'https://[::ffff:7f00:1]/'],
    ['IPv4-mapped metadata', 'https://[::ffff:169.254.169.254]/'],
    ['decimal IPv4 literal', 'https://2130706433/'],
    ['hex IPv4 literal', 'https://0x7f000001/'],
    ['octal IPv4 literal', 'https://0177.0.0.1/'],
    ['short-form IPv4 literal', 'https://127.1/'],
    ['hex-dotted private literal', 'https://0xac.0x12.0.2/'],
  ])('%s — %s', async (_name, url) => {
    await expect(safeFetch(url, { allowPrivate: true })).rejects.toBeInstanceOf(EgressDeniedError);
  });

  it.each([['file:///etc/passwd'], ['gopher://127.0.0.1/'], ['ftp://example.com/']])(
    'only http(s): %s',
    async (url) => {
      await expect(safeFetch(url, { allowPrivate: true })).rejects.toBeInstanceOf(
        EgressDeniedError,
      );
    },
  );

  it('plain http is refused without the operator opt-in, and the host is never reached', async () => {
    await expect(safeFetch(`${base}/`, { allowPrivate: true })).rejects.toBeInstanceOf(
      EgressDeniedError,
    );
    expect(hits).toBe(0);
  });

  it('a public-looking name that resolves to a private address is refused', async () => {
    const lookup = jest
      .spyOn(dns, 'lookup')
      .mockResolvedValue([{ address: '172.18.0.2', family: 4 }] as never);
    try {
      await expect(assertPublicHttpUrl('https://innocent.example/')).rejects.toThrow(
        /non-public address \(172\.18\.0\.2\)/,
      );
      await expect(
        safeFetch('https://innocent.example/', { allowPrivate: true }),
      ).rejects.toBeInstanceOf(EgressDeniedError);
    } finally {
      lookup.mockRestore();
    }
  });

  it('a name with one public and one private answer is refused', async () => {
    const lookup = jest.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ] as never);
    try {
      await expect(assertPublicHttpUrl('https://mixed.example/')).rejects.toBeInstanceOf(
        EgressDeniedError,
      );
    } finally {
      lookup.mockRestore();
    }
  });
});

describe('guardedPost (webhook and pack-endpoint deliveries)', () => {
  it('refuses a private target', async () => {
    await expect(
      guardedPost('https://172.18.0.2:4000/hook', { body: '{}' }),
    ).rejects.toBeInstanceOf(EgressDeniedError);
    await expect(guardedPost(`${base}/hook`, { body: '{}' })).rejects.toBeInstanceOf(
      EgressDeniedError,
    );
    expect(hits).toBe(0);
  });

  it('never follows a redirect: the caller gets the 3xx', async () => {
    const res = await guardedPost(`${base}/redirect`, { body: '{}', allowInsecure: true });
    expect(res.status).toBe(302);
    expect(hits).toBe(1);
  });

  it('the dev switch still refuses the metadata range', async () => {
    await expect(
      guardedPost('http://169.254.169.254/latest', { body: '{}', allowInsecure: true }),
    ).rejects.toBeInstanceOf(EgressDeniedError);
  });
});

describe('a tenant cannot aim preview, assist or a sync at a private address', () => {
  const vocab = vocabularyOf(CRM_MEMORY_PACK);
  const door = { vocabularyFor: async () => vocab } as unknown as RecordsDoorService;
  const endpoints = {
    ticket: {
      list: { path: '/tickets/search', method: 'POST' },
      items: 'results',
      paging: { style: 'offset', param: 'offset', sizeParam: 'limit', size: 2 },
      fields: { id: 'id', name: ['subject'], updatedAt: 'updated_at' },
    },
  };
  const tenantConfig = () => ({
    connector: 'rest_records',
    baseUrl: `${base}/api`,
    // The tenant's half of the opt-in: on its own it must change nothing.
    allowPrivate: true,
    authScheme: 'bearer',
    endpoints,
  });

  it('POST …/assist: the OpenAPI URL is not fetched', async () => {
    const svc = new MappingAssistantService(door, new ConfigService({ OPENAI_API_KEY: 'sk-stub' }));
    await expect(
      svc.assist('co_u_tenant', {
        packId: 'crm_memory',
        openapi: { url: `${base}/openapi.json` },
        allowPrivate: true,
      } as never),
    ).rejects.toThrow();
    expect(hits).toBe(0);
  });

  it('POST …/preview: no entity page is fetched', async () => {
    const credentials = {
      resolve: async () => 'tenant-supplied-token',
      hints: async () => null,
    } as unknown as CredentialProvider;
    const svc = new RecordsPreviewService(door, credentials, [new RestRecordsConnector()] as never);
    const outcome = await svc
      .preview('co_u_tenant', {
        packId: 'crm_memory',
        sourceId: 'custom',
        config: tenantConfig(),
        credential: 'secret',
      } as never)
      .then(
        (res) => ({ res }),
        (err: unknown) => ({ err }),
      );
    expect(hits).toBe(0);
    // Either the whole preview fails or each entity reports the refusal;
    // what it may never do is return rows.
    if ('res' in outcome) {
      const text = JSON.stringify(outcome.res);
      expect(text).not.toContain('"records":[{');
    }
  });

  it('POST …/:id/sync: the connector the sync runs refuses to list', async () => {
    const connector = new RestRecordsConnector();
    const ctx: ConnectorCtx = {
      companyId: 'co_u_tenant',
      connection: {
        id: 'source_connection:t1',
        packId: 'crm_memory',
        sourceId: 'custom',
        kind: 'native',
        connector: 'rest_records',
        shape: 'structure',
        host: 'server',
        config: tenantConfig(),
        credential: 'tenant-supplied-token',
        credentialSource: 'secret',
        contentPolicy: 'text',
        vertical: 'crm',
        recorder: 'r',
        userId: null,
      },
      signal: new AbortController().signal,
      log: () => undefined,
    };
    await expect(connector.list(ctx, 'ticket', { since: null, page: null })).rejects.toThrow();
    expect(hits).toBe(0);
  });
});
