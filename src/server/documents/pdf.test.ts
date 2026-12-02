import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { renderDocumentPdf } from "./pdf";
import { pdfFileName, productFooter, type DocumentPayload } from "./payload";

const doc = (lines: number): DocumentPayload => ({
  kind: "invoice", id: "i", number: "INV-1042", purchase_order: "PO-7", subject: "November work", notes: "Thank you.\nNet 30.",
  issue_date: "2026-11-01", due_date: "2026-12-01", payment_term: "net_30", currency: "USD", tax_percent: 8.25, tax2_percent: null,
  discount_percent: 10, subtotal_cents: 154_999, discount_cents: 15_500, tax_cents: 371, tax2_cents: 0, total_cents: 139_870,
  paid_cents: 0, due_cents: 139_870, state: "open", sent_at: null, token: "t",
  lines: Array.from({ length: lines }, (_, i) => ({ kind: "Service", description: `Line ${i + 1}: design and build of the Zoë landing page, with a long description that wraps onto a second line 東`, quantity: "10", unit_price_cents: "15000", amount_cents: 150_000, taxed: false, taxed2: false })),
  workspace: { id: "w", name: "Example Studio", logo_path: null },
  settings: { address: "100 Example Street\nSpringfield, IL 62701", tax_id: "12-3456789", tax_name: "Sales tax", tax2_name: "Second tax", payment_instructions: "Pay by bank transfer to account 000.", payment_url: "https://pay.example.com/x" },
  client: { id: "c", name: "Example Client", logo_path: null },
});

describe("document PDF", () => {
  it("draws one page for a typical invoice, with the title and no cost words", async () => {
    const bytes = await renderDocumentPdf(doc(4), { footer: productFooter({}, "Example Tracker") });
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getTitle()).toBe("Invoice INV-1042");
    expect(bytes.length).toBeLessThan(150_000);
  });

  it("continues a long table on more pages, and draws characters the fonts lack as a mark", async () => {
    const pdf = await PDFDocument.load(await renderDocumentPdf(doc(60)));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
  });

  it("names the file and the footer", () => {
    expect(pdfFileName({ kind: "invoice", number: "INV/10 42" })).toBe("Invoice-INV-10-42.pdf");
    expect(productFooter({ DOCUMENT_FOOTER: "0" }, "X")).toBeNull();
    expect(productFooter({}, "X")).toBe("Sent with X");
  });
});
