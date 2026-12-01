import "server-only";
import { lookup as dnsLookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Transform } from "node:stream";
import { isAllowedHostname, isPublicAddress } from "./hosts";
import {
  ALLOWED_ICON_TYPES,
  checkImage,
  MAX_HTML_BYTES,
  MAX_ICON_BYTES,
  parseIconLinks,
  parseManifestIcons,
  rankIcons,
  type IconCandidate,
} from "./icons";

// Fetches a website's icon on the server. The domain comes from a person, so every request is
// guarded against server-side request forgery:
//   - only https on port 443, only hostnames that pass isAllowedHostname;
//   - the hostname is resolved here, every address must be public (isPublicAddress), and the
//     socket connects to that validated address through a pinned lookup, so a second DNS answer
//     cannot send the connection elsewhere; TLS still verifies the certificate for the hostname;
//   - redirects are followed by hand, at most 3, and each hop is checked the same way;
//   - bodies are capped (512 KB for HTML and manifests, 1 MB for icons) and each request stops
//     after 5 seconds.

const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;
const MAX_CANDIDATES = 5;
const USER_AGENT = "time-tracker-icon-fetcher";

export type FetchedIcon = { bytes: Uint8Array; contentType: string; ext: string };

type Response = { url: string; status: number; contentType: string; body: Uint8Array };

class Refused extends Error {}

/** Resolves host and returns one address, refusing the host when any answer is not public. */
async function resolvePublic(host: string): Promise<{ address: string; family: 4 | 6 }> {
  const answers = await dnsLookup(host, { all: true, verbatim: true });
  if (answers.length === 0) throw new Refused(`no address for ${host}`);
  for (const a of answers) {
    if (!isPublicAddress(a.address)) throw new Refused(`${host} resolves to a non-public address`);
  }
  const first = answers[0];
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Refused("bad URL");
  }
  if (url.protocol !== "https:") throw new Refused("not https");
  if (url.port !== "" && url.port !== "443") throw new Refused("port not allowed");
  if (url.username || url.password) throw new Refused("credentials in URL");
  if (!isAllowedHostname(url.hostname)) throw new Refused("host not allowed");
  return url;
}

function decoder(encoding: string | undefined): Transform | null {
  const e = (encoding ?? "").trim().toLowerCase();
  if (e === "" || e === "identity") return null;
  if (e === "gzip" || e === "x-gzip") return createGunzip();
  if (e === "deflate") return createInflate();
  if (e === "br") return createBrotliDecompress();
  throw new Refused(`unsupported content encoding ${e}`);
}

/** One GET to a checked URL through the pinned address, without following redirects. */
async function getOnce(url: URL, accept: string, maxBytes: number): Promise<Response & { location: string | null }> {
  const pinned = await resolvePublic(url.hostname);
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options && (options as { all?: boolean }).all) {
      (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [pinned]);
    } else {
      callback(null, pinned.address, pinned.family);
    }
  };

  return new Promise((resolvePromise, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const req = request(
      {
        protocol: "https:",
        hostname: url.hostname,
        servername: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        agent: false,
        lookup,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: accept,
          "Accept-Encoding": "gzip, deflate, br",
        },
      },
      (res: IncomingMessage) => {
        // Check again the address the socket actually reached.
        const remote = res.socket?.remoteAddress;
        if (remote && !isPublicAddress(remote)) {
          res.destroy();
          done(() => reject(new Refused("connected to an unexpected address")));
          return;
        }
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : null;
        const contentType = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (status >= 300 && status < 400) {
          res.destroy();
          done(() => resolvePromise({ url: url.toString(), status, contentType, body: new Uint8Array(), location }));
          return;
        }
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.destroy();
          done(() => reject(new Refused("response too large")));
          return;
        }
        let stream: NodeJS.ReadableStream = res;
        try {
          const d = decoder(res.headers["content-encoding"]);
          if (d) {
            res.on("error", (e) => d.destroy(e));
            stream = res.pipe(d);
          }
        } catch (e) {
          res.destroy();
          done(() => reject(e));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        stream.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            done(() => reject(new Refused("response too large")));
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () =>
          done(() =>
            resolvePromise({
              url: url.toString(),
              status,
              contentType,
              body: new Uint8Array(Buffer.concat(chunks)),
              location,
            }),
          ),
        );
        stream.on("error", (e) => done(() => reject(e)));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      done(() => reject(new Refused("timed out")));
    }, TIMEOUT_MS);
    req.on("error", (e) => done(() => reject(e)));
    req.end();
  });
}

/** GET with at most 3 redirects, each hop checked as a new request. */
async function get(raw: string, accept: string, maxBytes: number): Promise<Response> {
  let url = checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const res = await getOnce(url, accept, maxBytes);
    if (res.status >= 300 && res.status < 400) {
      if (!res.location || hop >= MAX_REDIRECTS) throw new Refused("too many redirects");
      url = checkUrl(new URL(res.location, url).toString());
      continue;
    }
    return res;
  }
}

async function tryIcon(raw: string): Promise<FetchedIcon | null> {
  try {
    const res = await get(raw, "image/png,image/*;q=0.8", MAX_ICON_BYTES);
    if (res.status !== 200 || !ALLOWED_ICON_TYPES.has(res.contentType)) return null;
    const check = checkImage(res.body, ["png", "jpeg", "webp", "gif", "ico"]);
    if (!check.ok) return null;
    return { bytes: res.body, contentType: check.contentType, ext: check.ext };
  } catch {
    return null;
  }
}

/**
 * The icon of the website at https://<domain>/: the best declared icon (see rankIcons), else
 * /favicon.ico. Returns null when the domain is refused or no icon could be read.
 */
export async function fetchSiteIcon(domain: string): Promise<FetchedIcon | null> {
  if (!isAllowedHostname(domain)) return null;
  const home = `https://${domain}/`;

  let candidates: IconCandidate[] = [];
  let finalUrl = home;
  try {
    const page = await get(home, "text/html,application/xhtml+xml", MAX_HTML_BYTES);
    finalUrl = page.url;
    if (page.status === 200 && /html/.test(page.contentType)) {
      const html = new TextDecoder("utf-8", { fatal: false }).decode(page.body);
      const { icons, manifest } = parseIconLinks(html, page.url);
      candidates = icons;
      if (manifest) {
        try {
          const m = await get(manifest, "application/manifest+json,application/json", MAX_HTML_BYTES);
          if (m.status === 200) {
            candidates = candidates.concat(parseManifestIcons(new TextDecoder().decode(m.body), m.url));
          }
        } catch {
          // A broken manifest leaves the link tags.
        }
      }
    }
  } catch {
    // The page could not be read; fall back to /favicon.ico.
  }

  for (const c of rankIcons(candidates).slice(0, MAX_CANDIDATES)) {
    const icon = await tryIcon(c.url);
    if (icon) return icon;
  }

  const fallbacks = new Set([new URL("/favicon.ico", finalUrl).toString(), `https://${domain}/favicon.ico`]);
  for (const f of fallbacks) {
    const icon = await tryIcon(f);
    if (icon) return icon;
  }
  return null;
}
