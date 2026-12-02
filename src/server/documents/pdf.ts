// The PDF of an invoice or estimate, drawn with pdf-lib (pure JavaScript, no native parts, no
// browser): about 1 MB of code plus the three font files in ./fonts (Inter and Host Grotesk, SIL
// Open Font License), which are cut to the Latin, Latin-1 and Latin Extended-A characters (about
// 43 KB each, made with fonttools' pyftsubset) and embedded whole, because pdf-lib's own
// subsetting drops glyphs from these files. A one-page document is about 130 KB. Characters
// outside those ranges are drawn as "?". Letter size,
// one page for a typical document; long line tables continue on further pages with the table
// header repeated. The workspace's logo is drawn when it is a PNG or JPEG. No "server-only"
// import, so tests render it.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { formatCurrency, quantityText, unitPriceText } from "@/domain/invoices/totals";
import { longDate } from "@/domain/invoices/templates";
import { documentTitle, type DocumentPayload } from "./payload";

const FONT_DIR = join(process.cwd(), "src", "server", "documents", "fonts");

let fontCache: Promise<{ regular: Uint8Array; semibold: Uint8Array; display: Uint8Array }> | null = null;
function fonts() {
  fontCache ??= Promise.all([
    readFile(join(FONT_DIR, "Inter-Regular.ttf")),
    readFile(join(FONT_DIR, "Inter-SemiBold.ttf")),
    readFile(join(FONT_DIR, "HostGrotesk-Medium.ttf")),
  ]).then(([regular, semibold, display]) => ({ regular, semibold, display }));
  return fontCache;
}

const INK = rgb(0x1f / 255, 0x20 / 255, 0x1b / 255);
const MUTED = rgb(0x55 / 255, 0x56 / 255, 0x4e / 255);
const RULE = rgb(0xd9 / 255, 0xda / 255, 0xcf / 255);
const BAND = rgb(0xf4 / 255, 0xf5 / 255, 0xee / 255);

const PAGE_W = 612;
const PAGE_H = 792;
const M = 54; // margin
const CONTENT_W = PAGE_W - 2 * M;

type Fonts = { regular: PDFFont; semibold: PDFFont; display: PDFFont };

/** Replaces characters the fonts cannot draw, so one odd character never stops the document. */
function drawable(font: PDFFont, text: string): string {
  const set = new Set(font.getCharacterSet());
  let out = "";
  for (const ch of text.replace(/\r/g, "").replace(/\t/g, " ")) {
    const cp = ch.codePointAt(0) ?? 0;
    out += ch === "\n" || set.has(cp) ? ch : "?";
  }
  return out;
}

/** Splits text into lines no wider than width, keeping the person's line breaks. */
export function wrap(font: PDFFont, size: number, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of drawable(font, text).split("\n")) {
    const words = para.split(/ +/);
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      // A word longer than the width is cut.
      let w = word;
      while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
        let cut = w.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > width) cut--;
        out.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

/** "Nov 1, 2026". */
function shortDate(date: string): string {
  return new Date(`${date.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}

function text(page: PDFPage, f: PDFFont, s: string, x: number, y: number, size: number, color = INK) {
  page.drawText(drawable(f, s), { x, y, size, font: f, color });
}

function right(page: PDFPage, f: PDFFont, s: string, xRight: number, y: number, size: number, color = INK) {
  const t = drawable(f, s);
  page.drawText(t, { x: xRight - f.widthOfTextAtSize(t, size), y, size, font: f, color });
}

export type PdfOptions = {
  /** PNG or JPEG bytes of the workspace logo, or null. */
  logo?: Uint8Array | null;
  /** A short line at the foot of each page, or null for none. */
  footer?: string | null;
};

export async function renderDocumentPdf(d: DocumentPayload, opts: PdfOptions = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const bytes = await fonts();
  const f: Fonts = {
    regular: await pdf.embedFont(bytes.regular, { subset: false }),
    semibold: await pdf.embedFont(bytes.semibold, { subset: false }),
    display: await pdf.embedFont(bytes.display, { subset: false }),
  };
  pdf.setTitle(documentTitle(d));
  pdf.setAuthor(d.workspace.name);
  pdf.setSubject(d.subject || documentTitle(d));
  pdf.setProducer(d.workspace.name);
  pdf.setCreator(d.workspace.name);

  let logo: PDFImage | null = null;
  if (opts.logo && opts.logo.length > 8) {
    try {
      const b = opts.logo;
      logo = b[0] === 0x89 && b[1] === 0x50 ? await pdf.embedPng(b) : b[0] === 0xff && b[1] === 0xd8 ? await pdf.embedJpg(b) : null;
    } catch {
      logo = null;
    }
  }

  const money = (c: number) => formatCurrency(c, d.currency);
  const pages: PDFPage[] = [];
  let page = pdf.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let y = PAGE_H - M;

  // Header: the workspace on the left, the document on the right.
  let leftY = y;
  if (logo) {
    const ratio = logo.width / logo.height;
    let h = 36;
    let w = ratio * h;
    if (w > 160) {
      w = 160;
      h = w / ratio;
    }
    page.drawImage(logo, { x: M, y: leftY - h, width: w, height: h });
    leftY -= h + 12;
  }
  text(page, f.display, d.workspace.name, M, leftY - 14, 14);
  leftY -= 30;
  const addr = [...(d.settings?.address ?? "").split("\n").map((l) => l.trim()).filter(Boolean)];
  if (d.settings?.tax_id) addr.push(`Tax ID ${d.settings.tax_id}`);
  for (const l of addr.slice(0, 6)) {
    for (const w of wrap(f.regular, 9, l, 240)) {
      text(page, f.regular, w, M, leftY, 9, MUTED);
      leftY -= 13;
    }
  }

  const xr = PAGE_W - M;
  right(page, f.display, d.kind === "invoice" ? "Invoice" : "Estimate", xr, y - 20, 22);
  let ry = y - 44;
  const meta: [string, string][] = [[d.kind === "invoice" ? "Invoice number" : "Estimate number", d.number]];
  meta.push(["Issue date", longDate(d.issue_date)]);
  if (d.kind === "invoice" && d.due_date) meta.push(["Due date", longDate(d.due_date)]);
  if (d.purchase_order) meta.push(["Purchase order", d.purchase_order]);
  if (d.period_start && d.period_end) meta.push(["Period", `${shortDate(d.period_start)} to ${shortDate(d.period_end)}`]);
  // Labels start at one left edge; values end at the right margin.
  for (const [k, v] of meta) {
    text(page, f.regular, k, xr - 240, ry, 9, MUTED);
    right(page, f.semibold, v, xr, ry, 9);
    ry -= 14;
  }
  y = Math.min(leftY, ry) - 16;

  // Bill to, subject.
  text(page, f.regular, d.kind === "invoice" ? "Bill to" : "Prepared for", M, y, 9, MUTED);
  y -= 15;
  text(page, f.semibold, d.client.name, M, y, 11);
  y -= 22;
  if (d.subject) {
    for (const l of wrap(f.semibold, 11, d.subject, CONTENT_W)) {
      text(page, f.semibold, l, M, y, 11);
      y -= 15;
    }
    y -= 8;
  }

  // The line table.
  const col = { item: M, desc: M + 80, qty: xr - 168, price: xr - 84, amount: xr };
  const descW = col.qty - 48 - col.desc;
  const head = () => {
    page.drawRectangle({ x: M - 6, y: y - 7, width: CONTENT_W + 12, height: 22, color: BAND });
    text(page, f.semibold, "Item", col.item, y, 8.5, MUTED);
    text(page, f.semibold, "Description", col.desc, y, 8.5, MUTED);
    right(page, f.semibold, "Quantity", col.qty, y, 8.5, MUTED);
    right(page, f.semibold, "Unit price", col.price, y, 8.5, MUTED);
    right(page, f.semibold, "Amount", col.amount, y, 8.5, MUTED);
    y -= 26;
  };
  const newPage = () => {
    page = pdf.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = PAGE_H - M;
    text(page, f.regular, `${documentTitle(d)}, continued`, M, y, 9, MUTED);
    y -= 26;
  };
  head();
  for (const l of d.lines) {
    const descLines = wrap(f.regular, 9.5, l.description || "", descW);
    const kindLines = wrap(f.regular, 9.5, l.kind, 80);
    const rows = Math.max(descLines.length, kindLines.length, 1);
    const need = rows * 13 + 10;
    if (y - need < M + 40) {
      newPage();
      head();
    }
    for (let i = 0; i < rows; i++) {
      if (kindLines[i]) text(page, f.regular, kindLines[i], col.item, y - i * 13, 9.5, MUTED);
      if (descLines[i]) text(page, f.regular, descLines[i], col.desc, y - i * 13, 9.5);
    }
    right(page, f.regular, quantityText(String(l.quantity)), col.qty, y, 9.5);
    right(page, f.regular, `${unitPriceText(String(l.unit_price_cents))}`, col.price, y, 9.5);
    right(page, f.regular, money(Number(l.amount_cents)), col.amount, y, 9.5);
    y -= rows * 13 + 4;
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: xr, y: y + 2 }, thickness: 0.5, color: RULE });
    y -= 8;
  }

  // Totals.
  const totals: [string, string, boolean][] = [["Subtotal", money(d.subtotal_cents), false]];
  if (d.discount_cents) totals.push([`Discount (${Number(d.discount_percent)}%)`, `-${money(d.discount_cents)}`, false]);
  if (d.tax_cents) totals.push([`${d.settings?.tax_name ?? "Tax"} (${Number(d.tax_percent)}%)`, money(d.tax_cents), false]);
  if (d.tax2_cents) totals.push([`${d.settings?.tax2_name ?? "Second tax"} (${Number(d.tax2_percent)}%)`, money(d.tax2_cents), false]);
  totals.push(["Total", money(d.total_cents), d.kind === "estimate" || !d.paid_cents]);
  if (d.kind === "invoice" && d.paid_cents) {
    totals.push(["Paid", `-${money(d.paid_cents)}`, false]);
    totals.push(["Amount due", money(d.due_cents ?? 0), true]);
  }
  if (y - totals.length * 18 - 20 < M + 40) newPage();
  y -= 6;
  for (const [k, v, strong] of totals) {
    if (strong) {
      y -= 6;
      page.drawLine({ start: { x: xr - 220, y: y + 15 }, end: { x: xr, y: y + 15 }, thickness: 0.8, color: INK });
      y -= 4;
      right(page, f.semibold, k, xr - 110, y, 11);
      right(page, f.display, v, xr, y, 13);
      y -= 22;
    } else {
      right(page, f.regular, k, xr - 110, y, 9.5, MUTED);
      right(page, f.regular, v, xr, y, 9.5);
      y -= 16;
    }
  }
  y -= 10;

  // Notes and payment instructions.
  const blocks: [string, string][] = [];
  if (d.notes?.trim()) blocks.push(["Notes", d.notes.trim()]);
  if (d.kind === "invoice") {
    const pay = [d.settings?.payment_instructions?.trim() ?? "", d.settings?.payment_url ? `Pay online: ${d.settings.payment_url}` : ""].filter(Boolean).join("\n");
    if (pay) blocks.push(["How to pay", pay]);
  }
  for (const [title, body] of blocks) {
    const lines = wrap(f.regular, 9.5, body, CONTENT_W);
    if (y - 18 - lines.length * 13 < M + 30) newPage();
    text(page, f.semibold, title, M, y, 9.5);
    y -= 15;
    for (const l of lines) {
      if (y < M + 30) newPage();
      text(page, f.regular, l, M, y, 9.5, MUTED);
      y -= 13;
    }
    y -= 12;
  }

  pages.forEach((p, i) => {
    if (pages.length > 1) right(p, f.regular, `Page ${i + 1} of ${pages.length}`, xr, M - 24, 8, MUTED);
    if (opts.footer) text(p, f.regular, opts.footer, M, M - 24, 8, MUTED);
  });
  return pdf.save();
}
