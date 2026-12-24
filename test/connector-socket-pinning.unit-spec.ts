/**
 * The S3 and IMAP connectors open their own sockets, so the address check
 * made on the endpoint as typed is not enough: the name is resolved again
 * at connect time. A loopback listener stands in for "an internal
 * service"; the pre-flight is told the name is public, and the listener
 * must still never be reached.
 */
import { promises as dns } from 'node:dns';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { ConnectorCtx } from '../src/source-plane/connector';
import { ImapClient } from '../src/source-plane/connectors/imap-client';
import { S3Connector } from '../src/source-plane/connectors/s3.connector';

let internal: Server;
let port: number;
let connections = 0;
let preflight: jest.SpyInstance;
const saved: Record<string, string | undefined> = {};
const FLAGS = ['SOURCE_EGRESS_ALLOW_PRIVATE', 'SOURCE_KIND_S3'];

beforeAll(async () => {
  internal = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
  port = (internal.address() as AddressInfo).port;
  for (const k of FLAGS) saved[k] = process.env[k];
});

beforeEach(() => {
  connections = 0;
  delete process.env.SOURCE_EGRESS_ALLOW_PRIVATE;
  // The pre-flight's resolution says "public"; the socket's own says loopback.
  preflight = jest
    .spyOn(dns, 'lookup')
    .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
});

afterEach(() => preflight.mockRestore());

afterAll(async () => {
  for (const k of FLAGS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await new Promise<void>((r) => internal.close(() => r()));
});

describe('a name that answers differently at connect time', () => {
  it('IMAP: the socket is never opened', async () => {
    await expect(
      ImapClient.connect({
        host: 'localhost',
        port,
        tls: true,
        user: 'u',
        password: 'p',
        allowPrivate: true,
        signal: new AbortController().signal,
      } as never),
    ).rejects.toThrow(/refused address/);
    expect(connections).toBe(0);
  });

  it('S3: the endpoint the SDK dials is never reached', async () => {
    const connector = new S3Connector();
    const ctx = {
      connection: {
        shape: 'document',
        credential: 'AKIAEXAMPLE:secret',
        config: {
          bucket: 'docs',
          endpoint: `https://localhost:${port}`,
          forcePathStyle: true,
          allowPrivate: true,
        },
      },
      signal: new AbortController().signal,
      log: () => {},
    } as unknown as ConnectorCtx;
    const walk = async () => {
      for await (const _ of connector.enumerate(ctx, {} as never)) void _;
    };
    await expect(walk()).rejects.toThrow(/refused address/);
    expect(connections).toBe(0);
  }, 30_000);
});
