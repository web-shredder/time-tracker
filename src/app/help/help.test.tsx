import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { needsSession } from "@/proxy";
import { GUIDES } from "./_content/guides";
import { HELP_IMAGES } from "./_content/images";
import { HELP_LINKS } from "./_content/links";
import type { Guide } from "./_content/types";
import { GuideView } from "./GuideView";
import { linkTargets, plainText } from "./Inline";

const PUBLIC = join(process.cwd(), "public", "help");

/** Every text of a guide, marks included. */
function texts(g: Guide): string[] {
  return [
    g.title,
    g.description,
    g.lead,
    ...g.before,
    ...g.sections.flatMap((s) => [
      s.title,
      ...(s.before ?? []),
      ...(s.after ?? []),
      ...(s.steps ?? []).flatMap((st) => [st.do, st.see ?? "", st.image?.alt ?? ""]),
      ...(s.terms ?? []).flatMap((t) => [t.term, t.text]),
      ...(s.columns ?? []).flatMap((c) => [c.title, ...c.items]),
    ]),
    ...g.trouble.flatMap((t) => [t.problem, t.fix]),
  ].filter(Boolean);
}

/** The pixel size in a WebP file's header (lossy, lossless or extended). */
function webpSize(file: string): { width: number; height: number } {
  const b = readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP") throw new Error(`${file} is not a WebP file`);
  const chunk = b.toString("ascii", 12, 16);
  if (chunk === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (chunk === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  throw new Error(`${file} has an unknown WebP chunk ${chunk}`);
}

/**
 * Words and marks the guides do not use: filler, sales words, absolutes that are rarely literally
 * true, vague amounts, "ship" and the short form of "website". An absolute that is true of the
 * software is allowed by name in ALLOWED_ABSOLUTES.
 */
const BANNED = [
  "simply", "just", "easily", "easy", "seamless", "seamlessly", "powerful", "robust", "leverage", "unlock", "streamline",
  "ensure", "dive", "ship", "shipped", "site", "sites", "always", "never", "all", "every", "guarantee", "guaranteed",
  "some", "various", "a few", "please", "successfully", "effortless", "intuitive",
];

describe("help guides", () => {
  it("each guide has a lead, a Before you start list, steps and two to four problems", () => {
    expect(GUIDES.length).toBeGreaterThan(0);
    for (const g of GUIDES) {
      // A lead states what the reader has at the end. It gives a time only when someone measured it.
      expect(g.lead.length, g.slug).toBeGreaterThan(40);
      expect(g.before.length, g.slug).toBeGreaterThan(0);
      expect(g.sections.some((s) => s.steps?.length), g.slug).toBe(true);
      expect(g.trouble.length, g.slug).toBeGreaterThanOrEqual(2);
      expect(g.trouble.length, g.slug).toBeLessThanOrEqual(4);
      for (const s of g.sections) expect(s.steps?.length ?? 0, `${g.slug}#${s.id}`).toBeLessThanOrEqual(12);
      expect(new Set(g.sections.map((s) => s.id)).size, g.slug).toBe(g.sections.length);
    }
  });

  it("uses no banned word, em dash, exclamation mark or question mark", () => {
    for (const g of GUIDES) {
      for (const t of texts(g)) {
        const plain = plainText(t);
        expect(plain, `${g.slug}: ${plain}`).not.toMatch(/[\u2014\u2013]/);
        // Words in bold are the screen's own words, quoted exactly, such as "Download all data".
        const own = plainText(t.replace(/\*\*(.+?)\*\*/g, ""));
        expect(own, `${g.slug}: ${plain}`).not.toMatch(/[!?]/);
        for (const word of BANNED) {
          expect(own, `${g.slug} uses "${word}": ${plain}`).not.toMatch(new RegExp(`\\b${word}\\b`, "i"));
        }
      }
    }
  });

  it("links only to guides that exist", () => {
    const slugs = new Set(GUIDES.map((g) => `/help/${g.slug}`));
    for (const g of GUIDES) {
      for (const t of texts(g)) for (const href of linkTargets(t)) expect(slugs, `${g.slug} links to ${href}`).toContain(href);
    }
  });

  it("names each in-app help link after an existing guide", () => {
    for (const link of Object.values(HELP_LINKS)) {
      const guide = GUIDES.find((g) => `/help/${g.slug}` === link.href);
      expect(guide, link.href).toBeDefined();
      expect(link.title).toBe(guide?.title);
    }
  });

  it("has each screenshot on disk with the recorded size, under 150 KB, and no unused screenshot", () => {
    const used = GUIDES.flatMap((g) => g.sections.flatMap((s) => (s.steps ?? []).flatMap((st) => (st.image ? [st.image] : []))));
    for (const image of used) {
      const file = join(PUBLIC, image.src);
      expect(existsSync(file), image.src).toBe(true);
      expect(HELP_IMAGES[image.src], image.src).toBeDefined();
      expect(webpSize(file), image.src).toEqual(HELP_IMAGES[image.src]);
      expect(statSync(file).size, image.src).toBeLessThan(150 * 1024);
      // Shown at half size, so the pixel size must be even.
      expect(HELP_IMAGES[image.src].width % 2, image.src).toBe(0);
      expect(image.alt.length, image.src).toBeGreaterThan(20);
    }
    const usedNames = new Set(used.map((i) => i.src));
    for (const name of Object.keys(HELP_IMAGES)) {
      if (GUIDES.some((g) => name.startsWith(`${g.slug}/`))) expect(usedNames, `unused ${name}`).toContain(name);
    }
  });

  it("renders each guide with its steps, lazy images with fixed sizes and the problem list", () => {
    for (const g of GUIDES) {
      const html = renderToStaticMarkup(<GuideView guide={g} />);
      expect(html).toContain(`<h1>${g.title}</h1>`);
      expect(html).toContain("Before you start");
      expect(html).toContain("If something goes wrong");
      expect(html).toMatch(/<ol class="[^"]*steps/);
      for (const img of html.match(/<img [^>]+>/g) ?? []) {
        expect(img).toMatch(/loading="lazy"/);
        expect(img).toMatch(/width="\d+"/);
        expect(img).toMatch(/height="\d+"/);
      }
    }
  });

  it("is public: each guide has its own page, and the proxy lets signed-out visitors read /help and each guide", () => {
    expect(existsSync(join(process.cwd(), "src", "app", "help", "page.tsx"))).toBe(true);
    expect(needsSession("/help")).toBe(false);
    for (const g of GUIDES) {
      expect(existsSync(join(process.cwd(), "src", "app", "help", g.slug, "page.tsx")), g.slug).toBe(true);
      expect(needsSession(`/help/${g.slug}`)).toBe(false);
    }
  });
});
