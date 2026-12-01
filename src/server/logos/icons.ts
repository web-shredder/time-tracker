// Pure parts of the icon fetcher and of logo uploads: reading icon declarations from a page and
// its web app manifest, ranking them, recognizing image bytes, and refusing unsafe SVG files.

export const MAX_HTML_BYTES = 512 * 1024;
export const MAX_ICON_BYTES = 1024 * 1024;
export const MAX_ICON_SIZE = 512;

/** Content types the fetcher accepts in an icon response's Content-Type header. */
export const ALLOWED_ICON_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
]);

export type ImageKind = "png" | "jpeg" | "webp" | "gif" | "ico" | "svg";

export const KIND_INFO: Record<ImageKind, { contentType: string; ext: string }> = {
  png: { contentType: "image/png", ext: "png" },
  jpeg: { contentType: "image/jpeg", ext: "jpg" },
  webp: { contentType: "image/webp", ext: "webp" },
  gif: { contentType: "image/gif", ext: "gif" },
  ico: { contentType: "image/x-icon", ext: "ico" },
  svg: { contentType: "image/svg+xml", ext: "svg" },
};

export type IconCandidate = {
  url: string;
  /** Largest declared edge in pixels; 0 when unknown; Infinity for "any" (vector). */
  size: number;
  /** Declared or inferred kind, or null when unknown. */
  kind: ImageKind | null;
  source: "apple-touch-icon" | "icon" | "manifest";
};

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const body = tag.replace(/^<\s*[a-zA-Z]+/, "").replace(/\/?>$/, "");
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)));
}

/** The largest edge in a sizes attribute ("16x16 32x32", "any"), 0 when absent or unreadable. */
export function parseSizes(sizes: string | undefined): number {
  if (!sizes) return 0;
  let best = 0;
  for (const token of sizes.trim().toLowerCase().split(/\s+/)) {
    if (token === "any") return Infinity;
    const m = /^(\d{1,5})x(\d{1,5})$/.exec(token);
    if (m) best = Math.max(best, Math.max(Number(m[1]), Number(m[2])));
  }
  return best;
}

/** The kind from a type attribute, else from the URL's file extension. */
export function kindOf(type: string | undefined, url: string): ImageKind | null {
  const t = (type ?? "").trim().toLowerCase().split(";")[0];
  if (t === "image/png") return "png";
  if (t === "image/jpeg" || t === "image/jpg") return "jpeg";
  if (t === "image/webp") return "webp";
  if (t === "image/gif") return "gif";
  if (t === "image/x-icon" || t === "image/vnd.microsoft.icon") return "ico";
  if (t === "image/svg+xml") return "svg";
  let path = "";
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return null;
  }
  const ext = /\.([a-z0-9]+)$/.exec(path)?.[1];
  if (ext === "png") return "png";
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "webp") return "webp";
  if (ext === "gif") return "gif";
  if (ext === "ico") return "ico";
  if (ext === "svg") return "svg";
  return null;
}

function resolve(href: string, base: string): string | null {
  try {
    const url = new URL(href.trim(), base);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Icons declared by <link rel> tags in a page, resolved against the page URL (and a <base href>
 * when present). Mask icons and non-https URLs are left out. Also returns the manifest URL.
 */
export function parseIconLinks(html: string, pageUrl: string): { icons: IconCandidate[]; manifest: string | null } {
  let base = pageUrl;
  const baseTag = /<base\b[^>]*>/i.exec(html);
  if (baseTag) {
    const href = attributes(baseTag[0]).href;
    if (href) base = resolve(href, pageUrl) ?? pageUrl;
  }

  const icons: IconCandidate[] = [];
  let manifest: string | null = null;
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = attributes(match[0]);
    const rels = (attrs.rel ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!attrs.href) continue;
    if (rels.includes("manifest")) {
      manifest ??= resolve(attrs.href, base);
      continue;
    }
    if (rels.includes("mask-icon")) continue;
    const isApple = rels.includes("apple-touch-icon") || rels.includes("apple-touch-icon-precomposed");
    if (!isApple && !rels.includes("icon")) continue;
    const url = resolve(attrs.href, base);
    if (!url) continue;
    const kind = kindOf(attrs.type, url);
    let size = parseSizes(attrs.sizes);
    if (isApple && size === 0) size = 180;
    if (kind === "svg" && size === 0) size = Infinity;
    icons.push({ url, size, kind: isApple && kind === null ? "png" : kind, source: isApple ? "apple-touch-icon" : "icon" });
  }
  return { icons, manifest };
}

/** Icons listed in a web app manifest, resolved against the manifest URL. Monochrome icons are left out. */
export function parseManifestIcons(text: string, manifestUrl: string): IconCandidate[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (data as { icons?: unknown })?.icons;
  if (!Array.isArray(list)) return [];
  const icons: IconCandidate[] = [];
  for (const item of list.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const { src, sizes, type, purpose } = item as Record<string, unknown>;
    if (typeof src !== "string") continue;
    if (typeof purpose === "string" && !purpose.split(/\s+/).includes("any") && purpose.trim() !== "") continue;
    const url = resolve(src, manifestUrl);
    if (!url) continue;
    const kind = kindOf(typeof type === "string" ? type : undefined, url);
    let size = parseSizes(typeof sizes === "string" ? sizes : undefined);
    if (kind === "svg" && size === 0) size = Infinity;
    icons.push({ url, size, kind, source: "manifest" });
  }
  return icons;
}

function kindRank(kind: ImageKind | null): number {
  if (kind === "png") return 0;
  if (kind === "jpeg" || kind === "webp" || kind === "gif") return 1;
  if (kind === null) return 2;
  if (kind === "svg") return 3;
  return 4; // ico
}

/**
 * Candidates in the order to try: raster icons at or under 512px first (PNG before other raster
 * kinds), largest first, then unknown kinds, then SVG, then ICO. Raster icons over 512px are
 * dropped. Duplicate URLs are kept once.
 */
export function rankIcons(icons: IconCandidate[]): IconCandidate[] {
  const seen = new Set<string>();
  return icons
    .filter((i) => {
      if (seen.has(i.url)) return false;
      seen.add(i.url);
      if (i.kind === "svg") return true;
      return i.size === Infinity || i.size <= MAX_ICON_SIZE;
    })
    .map((i) => (i.kind !== "svg" && i.size === Infinity ? { ...i, size: 0 } : i))
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || b.size - a.size);
}

/** The image kind of these bytes, from their signature, or null. SVG is recognized as text. */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  const b = bytes;
  const starts = (...sig: number[]) => sig.every((v, i) => b[i] === v);
  if (b.length >= 8 && starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (b.length >= 3 && starts(0xff, 0xd8, 0xff)) return "jpeg";
  if (b.length >= 6 && (starts(0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || starts(0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return "gif";
  if (b.length >= 12 && starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  if (b.length >= 6 && starts(0x00, 0x00, 0x01, 0x00) && (b[4] | (b[5] << 8)) > 0) return "ico";
  const head = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, 1024)).replace(/^﻿/, "").trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) return "svg";
  return null;
}

/**
 * True when an SVG file is safe to serve from our storage: no scripts, no event handler
 * attributes, no foreignObject, no DTD or entities, and no references outside the file.
 */
export function isSafeSvg(text: string): boolean {
  const s = text.toLowerCase();
  if (/<script\b/.test(s)) return false;
  if (/<foreignobject\b/.test(s)) return false;
  if (/<!doctype|<!entity/.test(s)) return false;
  if (/<\?xml-stylesheet/.test(s)) return false;
  if (/[\s"'/]on[a-z]+\s*=/.test(s)) return false;
  if (/javascript:|vbscript:|data:text\/html/.test(s)) return false;
  if (/@import/.test(s)) return false;
  if (/<(iframe|embed|object|handler|listener)\b/.test(s)) return false;
  if (/\b(xlink:)?href\s*=\s*["']?\s*(?!#)[^"'\s>]/.test(s)) return false;
  if (/url\(\s*["']?\s*(?!#)[^)"'\s]/.test(s)) return false;
  return true;
}

/**
 * Validates image bytes for a logo. Returns the type and extension to store, or an error.
 * `kinds` lists the kinds allowed for this source (uploads allow fewer than fetched icons).
 */
export function checkImage(
  bytes: Uint8Array,
  kinds: readonly ImageKind[],
): { ok: true; kind: ImageKind; contentType: string; ext: string } | { ok: false; error: string } {
  if (bytes.length === 0) return { ok: false, error: "The file is empty." };
  if (bytes.length > MAX_ICON_BYTES) return { ok: false, error: "The image is over 1 MB." };
  const kind = sniffImage(bytes);
  // SVG is refused for every source: a text filter cannot make an SVG safe to serve as an image
  // document, and logos are served from public storage.
  if (kind === "svg") return { ok: false, error: "SVG files are not accepted. Upload a PNG, JPEG or WebP image." };
  if (!kind || !kinds.includes(kind)) return { ok: false, error: "Upload a PNG, JPEG or WebP image." };
  if ((kind as string) === "svg") {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { ok: false, error: "The SVG file is not valid text." };
    }
    if (!isSafeSvg(text)) return { ok: false, error: "The SVG file has scripts or outside links. Upload a PNG instead." };
  }
  return { ok: true, kind, ...KIND_INFO[kind] };
}
