import { promises as dns } from 'node:dns';
import { BlockList, isIPv4, isIPv6 } from 'node:net';

/**
 * SSRF fence for operator-supplied outbound URLs (pack-declared external
 * MCP tool endpoints). Pure module — no Nest, no config; callers pass
 * `allowHttp` from their own flag.
 *
 * The check resolves the host and rejects when ANY address is
 * loopback / private / link-local / ULA / unspecified — which covers the
 * cloud metadata endpoint (169.254.169.254). Known limitation (stated in
 * docs/mcp-pack-tools.md): this check alone does not pin the address
 * between itself and a later fetch, so a fast-flux DNS rebind is a
 * residual risk for a caller that only pre-checks. The source plane's
 * connectors close it: `src/source-plane/connectors/pinned-request.ts`
 * re-checks every address at connect time with `isNonPublicAddress`.
 */
export class EgressDeniedError extends Error {}

export async function assertPublicHttpUrl(
  rawUrl: string,
  opts: { allowHttp?: boolean } = {},
): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new EgressDeniedError(`"${rawUrl}" is not a valid URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new EgressDeniedError(`endpoint "${rawUrl}" must use http(s), got ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new EgressDeniedError(`endpoint must not embed credentials in the URL`);
  }
  if (opts.allowHttp) {
    // Dev/test escape hatch (MCP_PACK_TOOLS_ALLOW_HTTP): permits plain
    // http AND loopback/private targets so a local endpoint is testable.
    // Never enable in production — it disables the SSRF fence entirely.
    return;
  }
  if (url.protocol !== 'https:') {
    throw new EgressDeniedError(`endpoint "${rawUrl}" must use https`);
  }
  // URL keeps IPv6 literals bracketed ("[::1]") — strip for lookup.
  await assertPublicHost(url.hostname.replace(/^\[|\]$/g, ''));
}

/**
 * The host half of the check, for a connection that is not HTTP (an
 * IMAP session over TLS): every address the name resolves to must be
 * public.
 */
export async function assertPublicHost(host: string): Promise<void> {
  let addrs: Array<{ address: string; family: number }>;
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    throw new EgressDeniedError(`cannot resolve endpoint host "${host}"`);
  }
  for (const { address, family } of addrs) {
    if (isNonPublicAddress(address, family)) {
      throw new EgressDeniedError(
        `endpoint host "${host}" resolves to a non-public address (${address})`,
      );
    }
  }
}

/**
 * True when a resolved address is not globally reachable — the predicate
 * `assertPublicHost` applies, exported for a connect-time `lookup` that
 * re-checks the address the socket actually dials (DNS-rebinding pin).
 */
export function isNonPublicAddress(address: string, family: number): boolean {
  return family === 6 ? isBlockedIPv6(address) : isBlockedIPv4(address);
}

/**
 * The IANA special-purpose address registries (RFC 6890 and successors):
 * every block that is not globally reachable, or is documentation,
 * benchmarking, multicast or reserved space. The hand-written list this
 * replaces had six IPv4 ranges and missed carrier-grade NAT (100.64/10),
 * benchmarking (198.18/15), multicast and reserved space, NAT64 and 6to4.
 */
const SPECIAL_PURPOSE = (() => {
  const list = new BlockList();
  for (const [net, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const) {
    list.addSubnet(net, prefix, 'ipv4');
  }
  for (const [net, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['100::', 64],
    ['2001::', 23],
    ['2001:db8::', 32],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ] as const) {
    list.addSubnet(net, prefix, 'ipv6');
  }
  return list;
})();

function isBlockedIPv4(ip: string): boolean {
  if (!isIPv4(ip)) return true; // unparseable → fail closed
  return SPECIAL_PURPOSE.check(ip, 'ipv4');
}

/**
 * IPv6, plus the IPv4 an address carries: IPv4-mapped (::ffff:0:0/96),
 * NAT64 (64:ff9b::/96, 64:ff9b:1::/48) and 6to4 (2002::/16) all reach an
 * IPv4 host, so they are judged by that host.
 */
function isBlockedIPv6(ip: string): boolean {
  const bare = ip.toLowerCase().split('%')[0] ?? '';
  if (!isIPv6(bare)) return true; // unparseable → fail closed
  const embedded = embeddedIPv4(bare);
  if (embedded !== null) return isBlockedIPv4(embedded);
  return SPECIAL_PURPOSE.check(bare, 'ipv6');
}

/**
 * The IPv4 address an IPv4-mapped, IPv4-translated, NAT64 or 6to4 IPv6
 * address carries, in dotted form, or null. An address arrives as a
 * string, so the mapped forms are matched in every spelling —
 * `::ffff:a.b.c.d`, `::ffff:7f00:1` and the fully expanded
 * `0:0:0:0:0:ffff:a.b.c.d` — not only the dotted quad. Exported for the
 * link-local fence (`pinned-request.ts`), which judges a narrower range
 * than the public policy but on the same address.
 */
export function embeddedIPv4(ip: string): string | null {
  const words = expandIPv6(ip);
  if (!words) return null;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
  if (w0 === 0x64 && w1 === 0xff9b) return v4(w6!, w7!);
  if (w0 === 0x2002) return v4(w1!, w2!);
  // ::ffff:a.b.c.d (mapped) and ::ffff:0:a.b.c.d (translated).
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return v4(w6!, w7!);
  }
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) {
    return v4(w6!, w7!);
  }
  // ::a.b.c.d (deprecated IPv4-compatible form).
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return v4(w6!, w7!);
  }
  return null;
}

/** The eight 16-bit words of an IPv6 address, with a dotted IPv4 tail allowed, or null. */
function expandIPv6(ip: string): number[] | null {
  let hex = ip;
  if (hex.includes('.')) {
    const colon = hex.lastIndexOf(':');
    if (colon < 0) return null;
    const octets = hex.slice(colon + 1).split('.');
    if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o))) return null;
    const n = octets.map(Number);
    if (!n.every((x) => x >= 0 && x <= 255)) return null;
    hex = `${hex.slice(0, colon)}:${((n[0]! << 8) | n[1]!).toString(16)}:${(
      (n[2]! << 8) |
      n[3]!
    ).toString(16)}`;
  }
  const [head, tail] = hex.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const fill = hex.includes('::') ? 8 - h.length - t.length : 0;
  if (fill < 0) return null;
  const words = [...h, ...Array<string>(fill).fill('0'), ...t].map((w) => parseInt(w, 16));
  return words.length === 8 && words.every((w) => Number.isInteger(w)) ? words : null;
}
