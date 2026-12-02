import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { ImageResponse } from "next/og";
import type { ReactNode } from "react";
import { brand } from "@/brand/config";

// The link preview images (Open Graph and X cards), 1200 x 630, drawn with ImageResponse from the
// opengraph-image files: src/app/opengraph-image.tsx (every page without its own), demo/, docs/ (the
// guides), docs/api/ and docs/api/[slug]/. A page that sets its own openGraph fields gets only an
// image from its own segment, so pages such as /privacy and each guide have a one-line file too. One family on the product's tokens (src/ui/tokens.css):
// the paper ground, warm black type, Host Grotesk for the headline and Inter for the rest, the brand
// mark and name from src/brand/config.ts, and at most one lime element per image. ImageResponse lays
// out with flexbox only, so every element with more than one child is display: flex.
//
// The fonts are the files the invoice PDF already bundles (src/server/documents/fonts), read from
// disk, never fetched. A brand mark at a path is read from public/; a mark at a URL is fetched once
// with a short timeout, and when that fails the image draws the name's first letter in a tile.

export const OG_SIZE = { width: 1200, height: 630 };
export const OG_TYPE = "image/png";

export const C = {
  paper: "#f4f5ee",
  paper200: "#e8e9de",
  white: "#ffffff",
  line: "#e5e5e0",
  text: "#1f201b",
  muted: "#55564e",
  faint: "#66665f",
  lime: "#e2f57a",
  lavender: "#ddcbf9",
  lavenderMarker: "#8e6cd6",
  green: "#c3d7c5",
  coral: "#f8c6bf",
  gray: "#d9dacf",
  darkGreen: "#4b5f52",
  maroon: "#5f4b57",
  onDark: "#f4f5ee",
};

const FONT_DIR = join(process.cwd(), "src", "server", "documents", "fonts");

type Font = { name: string; data: Buffer; weight: 400 | 500 | 600; style: "normal" };
let fontCache: Promise<Font[]> | null = null;
function fonts(): Promise<Font[]> {
  fontCache ??= Promise.all([
    readFile(join(FONT_DIR, "Inter-Regular.ttf")).then((data): Font => ({ name: "Inter", data, weight: 400, style: "normal" })),
    readFile(join(FONT_DIR, "Inter-SemiBold.ttf")).then((data): Font => ({ name: "Inter", data, weight: 600, style: "normal" })),
    readFile(join(FONT_DIR, "HostGrotesk-Medium.ttf")).then((data): Font => ({ name: "Host Grotesk", data, weight: 500, style: "normal" })),
  ]);
  return fontCache;
}

const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

function dataUri(type: string, data: Buffer): string {
  return `data:${type};base64,${data.toString("base64")}`;
}

/** The brand mark as a data URI, or null when it cannot be read; never throws. */
export async function loadMark(markUrl: string = brand.markUrl): Promise<string | null> {
  try {
    if (/^https?:\/\//i.test(markUrl)) {
      const res = await fetch(markUrl, { signal: AbortSignal.timeout(3000) });
      const type = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!res.ok || !Object.values(MIME).includes(type) || type === "image/webp") return null;
      return dataUri(type, Buffer.from(await res.arrayBuffer()));
    }
    if (markUrl.startsWith("/")) {
      const path = normalize(markUrl).replace(/^([/\\])+/, "");
      if (path.startsWith("..")) return null;
      const type = MIME[extname(path).toLowerCase()];
      if (!type || type === "image/webp") return null;
      return dataUri(type, await readFile(join(process.cwd(), "public", path)));
    }
  } catch {
    // A missing file, a timeout or a refused fetch: the letter tile instead.
  }
  return null;
}

let markCache: Promise<string | null> | null = null;
function mark(): Promise<string | null> {
  markCache ??= loadMark();
  return markCache;
}

const display = { fontFamily: "Host Grotesk", fontWeight: 500 } as const;

/** The brand mark and name, top left of every image. */
function BrandRow({ markSrc }: { markSrc: string | null }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
      {markSrc ? (
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
        <img src={markSrc} width={48} height={48} style={{ width: 48, height: 48 }} />
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 48,
            height: 48,
            borderRadius: 12,
            background: C.text,
            color: C.onDark,
            fontSize: 28,
            ...display,
          }}
        >
          {brand.name.trim().charAt(0).toUpperCase()}
        </div>
      )}
      <div style={{ display: "flex", fontSize: 34, color: C.text, letterSpacing: "-0.01em", ...display }}>{brand.name}</div>
    </div>
  );
}

/**
 * One image: the brand at the top left, the headline and one line under it at the bottom left, and
 * the product picture in the right half, which runs off the bottom edge.
 */
export async function shareImage({
  headline,
  line,
  picture,
  headlineSize = 80,
  textWidth = 540,
}: {
  headline: string;
  line: string;
  picture: ReactNode;
  headlineSize?: number;
  textWidth?: number;
}): Promise<ImageResponse> {
  const [fontList, markSrc] = await Promise.all([fonts(), mark()]);
  return new ImageResponse(
    (
      <div style={{ display: "flex", width: "100%", height: "100%", background: C.paper, position: "relative", fontFamily: "Inter", color: C.text }}>
        <div style={{ display: "flex", position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>{picture}</div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            width: textWidth + 72,
            height: "100%",
            padding: "64px 0 68px 72px",
          }}
        >
          <BrandRow markSrc={markSrc} />
          <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
            <div style={{ display: "flex", fontSize: headlineSize, lineHeight: 1.02, letterSpacing: "-0.03em", ...display }}>{headline}</div>
            <div style={{ display: "flex", fontSize: 34, lineHeight: 1.25, color: C.muted }}>{line}</div>
          </div>
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts: fontList },
  );
}

/** A white sheet with the app's panel radius in the right half, on the same 72px margins as the text, running off the bottom edge. */
export function Sheet({ children, left = 640, top = 64, width = 488, height = 640 }: { children: ReactNode; left?: number; top?: number; width?: number; height?: number }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        position: "absolute",
        left,
        top,
        width,
        height,
        background: C.white,
        borderRadius: 28,
        border: `2px solid ${C.line}`,
        overflow: "hidden",
      }}
    >
      {children}
    </div>
  );
}

/** The default preview: the product's one-line purpose beside this month's retainers. */
export function defaultImage() {
  return shareImage({ headline: "Time tracking for an agency team", line: "Hours against each retainer.", picture: <RetainersPicture />, headlineSize: 70 });
}

/** Alt text of the default preview. */
export const DEFAULT_ALT = `${brand.name}: retainers this month, hours used against each client's retainer`;

// The pictures.

/** Retainers this month: a client per row (the demo's sample clients) with hours used against the retainer's hours. */
export function RetainersPicture() {
  const rows = [
    { name: "Copperleaf Outfitters", used: 34, of: 40, fill: C.lavender },
    { name: "Kestrel Robotics", used: 52, of: 60, fill: C.darkGreen },
    { name: "Fenwick Cycles", used: 18, of: 30, fill: C.coral },
    { name: "Marigold Bakehouse", used: 38, of: 40, fill: C.lime },
    { name: "Larkspur Dental", used: 9, of: 20, fill: C.gray },
  ];
  return (
    <Sheet>
      <div style={{ display: "flex", padding: "36px 40px 24px", fontSize: 24, fontWeight: 600 }}>Retainers this month</div>
      <div style={{ display: "flex", flexDirection: "column", padding: "8px 40px", gap: 26 }}>
        {rows.map((r) => (
          <div key={r.name} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 22 }}>
              <span>{r.name}</span>
              <span style={{ color: C.muted }}>
                {r.used} of {r.of} h
              </span>
            </div>
            <div style={{ display: "flex", height: 18, borderRadius: 999, background: C.paper200 }}>
              <div style={{ display: "flex", width: `${Math.min(100, (r.used / r.of) * 100)}%`, height: 18, borderRadius: 999, background: r.fill }} />
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

type Block = { day: number; start: number; hours: number; title: string; fill: string; dark?: boolean };

/** The Time screen's week: the running timer above five days of colored entries. */
export function WeekPicture() {
  const days = [
    { name: "Mon", date: 30, total: "7:45" },
    { name: "Tue", date: 1, total: "6:30", today: true },
    { name: "Wed", date: 2, total: "7:15" },
  ];
  const blocks: Block[] = [
    { day: 0, start: 0, hours: 1.5, title: "Content retainer", fill: C.gray },
    { day: 0, start: 1.6, hours: 1.5, title: "Search retainer", fill: C.lavender },
    { day: 0, start: 3.4, hours: 2.2, title: "Product launch", fill: C.darkGreen, dark: true },
    { day: 1, start: 0.5, hours: 1.8, title: "Search retainer", fill: C.lavender },
    { day: 1, start: 2.4, hours: 1.3, title: "Business development", fill: C.green },
    { day: 2, start: 0, hours: 2.4, title: "Internal operations", fill: C.maroon, dark: true },
    { day: 2, start: 2.6, hours: 1.4, title: "Accessibility audit", fill: C.coral },
  ];
  const col = 162;
  const hour = 64;
  return (
    <Sheet>
      {/* The timer bar. */}
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "20px 20px 20px", padding: "0 10px 0 22px", height: 64, borderRadius: 999, background: C.lime }}>
        <div style={{ display: "flex", flexDirection: "column", flexGrow: 1 }}>
          <span style={{ fontSize: 22, fontWeight: 600 }}>Search retainer</span>
          <span style={{ fontSize: 17, color: C.muted }}>Copperleaf Outfitters</span>
        </div>
        <span style={{ fontSize: 30, ...display }}>1:24:05</span>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 46, height: 46, borderRadius: 999, background: C.text }}>
          <div style={{ display: "flex", width: 14, height: 14, borderRadius: 3, background: C.onDark }} />
        </div>
      </div>
      {/* Day heads. */}
      <div style={{ display: "flex", borderTop: `2px solid ${C.line}`, borderBottom: `2px solid ${C.line}` }}>
        {days.map((d, i) => (
          <div
            key={d.name}
            style={{
              display: "flex",
              flexDirection: "column",
              width: col,
              padding: "14px 16px",
              borderLeft: i === 0 ? "none" : `2px solid ${C.line}`,
              background: d.today ? "#f7f2fe" : C.white,
            }}
          >
            <span style={{ fontSize: 20 }}>
              {d.name} <span style={{ fontWeight: 600, marginLeft: 6 }}>{d.date}</span>
            </span>
            <span style={{ fontSize: 17, color: C.muted }}>{d.total}</span>
          </div>
        ))}
      </div>
      {/* The grid with its entries. */}
      <div style={{ display: "flex", position: "relative", flexGrow: 1 }}>
        {days.map((d, i) => (
          <div
            key={d.name}
            style={{ display: "flex", width: col, height: "100%", borderLeft: i === 0 ? "none" : `2px solid ${C.line}`, background: d.today ? "#f7f2fe" : C.white }}
          />
        ))}
        {blocks.map((b, i) => (
          <div
            key={i}
            style={{
              display: "flex",
              position: "absolute",
              left: b.day * col + 6,
              top: 12 + b.start * hour,
              width: col - 12,
              height: b.hours * hour - 6,
              borderRadius: 10,
              background: b.fill,
              color: b.dark ? C.onDark : C.text,
              padding: "8px 10px",
              fontSize: 16,
              fontWeight: 600,
              lineHeight: 1.2,
            }}
          >
            {b.title}
          </div>
        ))}
      </div>
    </Sheet>
  );
}

/** A list in a sheet: the guides, or an API page's endpoints. */
export function ListPicture({ title, rows }: { title: string; rows: { label: string; tag?: string; current?: boolean }[] }) {
  return (
    <Sheet>
      <div style={{ display: "flex", padding: "36px 40px 20px", fontSize: 24, fontWeight: 600 }}>{title}</div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        {rows.map((r) => (
          <div key={`${r.tag ?? ""}${r.label}`} style={{ display: "flex", alignItems: "center", gap: 16, padding: "0 24px", height: 72, borderTop: `2px solid ${C.line}` }}>
            {r.tag ? (
              <div
                style={{
                  display: "flex",
                  justifyContent: "center",
                  width: 92,
                  padding: "6px 0",
                  borderRadius: 999,
                  background: C.paper200,
                  fontSize: 18,
                  fontWeight: 600,
                }}
              >
                {r.tag}
              </div>
            ) : null}
            <span
              style={{
                display: "flex",
                alignItems: "center",
                height: 48,
                padding: "0 16px",
                borderRadius: 999,
                background: r.current ? C.lime : "transparent",
                fontSize: 24,
                fontWeight: r.current ? 600 : 400,
              }}
            >
              {r.label}
            </span>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
