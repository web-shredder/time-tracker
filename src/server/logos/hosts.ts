import { isIP } from "node:net";

// Pure checks for the icon fetcher: which hostnames it may request and which addresses it may
// connect to. Everything here refuses by default.

const HOSTNAME =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const BLOCKED_SUFFIXES = [
  ".local",
  ".internal",
  ".test",
  ".localhost",
  ".invalid",
  ".example",
  ".arpa",
  ".onion",
  ".lan",
  ".home",
  ".corp",
  ".intranet",
];

/**
 * True for a bare public hostname: lowercase letters, digits and hyphens in at least two labels,
 * a top-level label that starts with a letter, no IP literal, no port, no trailing dot, and not
 * a name reserved for local or private networks.
 */
export function isAllowedHostname(host: string): boolean {
  if (typeof host !== "string" || !HOSTNAME.test(host)) return false;
  if (isIP(host) !== 0) return false;
  if (host === "localhost") return false;
  return !BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * The website host typed by a person, as a bare lowercase hostname without "www.", or null.
 * Accepts "Example.com", "https://www.Example.com/about" or "www.example.com:443/x?y".
 */
export function normalizeDomain(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text === "" || text.length > 2048 || /\s/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  let host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("www.")) host = host.slice(4);
  return isAllowedHostname(host) ? host : null;
}

/** The four bytes of a dotted IPv4 address, or null. Refuses shorthand forms like "127.1". */
export function parseIPv4(text: string): [number, number, number, number] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((p) => (/^(0|[1-9]\d{0,2})$/.test(p) ? Number(p) : NaN));
  if (bytes.some((b) => !(b >= 0 && b <= 255))) return null;
  return bytes as [number, number, number, number];
}

/** The eight 16-bit groups of an IPv6 address, or null. Refuses zone ids. */
export function parseIPv6(text: string): number[] | null {
  if (isIP(text) !== 6 || text.includes("%")) return null;
  let head = text;
  let tail: number[] = [];
  const v4 = /:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const b = parseIPv4(v4[1]);
    if (!b) return null;
    tail = [(b[0] << 8) | b[1], (b[2] << 8) | b[3]];
    head = text.slice(0, v4.index + 1) + "0:0";
  }
  const halves = head.split("::");
  if (halves.length > 2) return null;
  const toGroups = (s: string) => (s === "" ? [] : s.split(":").map((g) => parseInt(g, 16)));
  const left = toGroups(halves[0]);
  const right = halves.length === 2 ? toGroups(halves[1]) : [];
  let groups: number[];
  if (halves.length === 2) {
    const fill = 8 - left.length - right.length;
    if (fill < 1) return null;
    groups = [...left, ...new Array<number>(fill).fill(0), ...right];
  } else {
    groups = left;
  }
  if (groups.length !== 8 || groups.some((g) => !(g >= 0 && g <= 0xffff))) return null;
  if (tail.length) {
    groups[6] = tail[0];
    groups[7] = tail[1];
  }
  return groups;
}

function publicIPv4([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0) return false; // this network
  if (a === 10) return false; // private
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, documentation
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/**
 * True only for a globally routable unicast address. Refuses private, loopback, link-local,
 * carrier-grade NAT, multicast, documentation and metadata ranges, and IPv6 forms that carry an
 * IPv4 address (mapped, compatible, NAT64, 6to4, Teredo) unless that address is public.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = parseIPv4(address);
  if (v4) return publicIPv4(v4);
  const g = parseIPv6(address);
  if (!g) return false;
  const embedded = (): [number, number, number, number] => [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff];

  // ::/96 (unspecified, loopback, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped).
  if (g.slice(0, 5).every((x) => x === 0)) {
    if (g[5] === 0xffff) return publicIPv4(embedded());
    return false;
  }
  // 64:ff9b::/96 NAT64: judge the embedded IPv4 address.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return publicIPv4(embedded());
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return false; // 64:ff9b:1::/48 local NAT64
  if (g[0] === 0x100 && g.slice(1, 4).every((x) => x === 0)) return false; // discard 100::/64
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo 2001::/32
  if (g[0] === 0x2001 && g[1] === 0xdb8) return false; // documentation
  if (g[0] === 0x2001 && g[1] >= 0x10 && g[1] <= 0x2f) return false; // ORCHID
  if (g[0] === 0x2002) return false; // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return false; // site-local fec0::/10
  if ((g[0] & 0xff00) === 0xff00) return false; // multicast
  // Global unicast is 2000::/3; everything else is unassigned or reserved.
  return (g[0] & 0xe000) === 0x2000;
}
