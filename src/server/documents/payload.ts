// The shape public.document_payload returns (migration 0053): what the PDF, the public page and
// the email show. It holds no cost, rate source or margin. No "server-only" import, so the PDF
// tests run it.

export type DocumentLine = {
  kind: string;
  description: string;
  quantity: number | string;
  unit_price_cents: number | string;
  amount_cents: number;
  taxed: boolean;
  taxed2: boolean;
};

export type DocumentPayload = {
  kind: "invoice" | "estimate";
  id: string;
  number: string;
  purchase_order: string;
  subject: string;
  notes: string;
  issue_date: string;
  due_date?: string;
  payment_term?: string;
  currency: string;
  tax_percent: number | null;
  tax2_percent: number | null;
  discount_percent: number | null;
  subtotal_cents: number;
  discount_cents: number;
  tax_cents: number;
  tax2_cents: number;
  total_cents: number;
  paid_cents?: number;
  due_cents?: number;
  state: string;
  period_start?: string | null;
  period_end?: string | null;
  sent_at: string | null;
  paid_date?: string | null;
  accepted_at?: string | null;
  declined_at?: string | null;
  decided_by_name?: string | null;
  token: string;
  lines: DocumentLine[];
  payments?: { amount_cents: number; paid_date: string }[];
  workspace: { id: string; name: string; logo_path: string | null };
  settings: {
    address: string;
    tax_id: string;
    tax_name: string;
    tax2_name: string;
    payment_instructions: string;
    payment_url: string | null;
  } | null;
  client: { id: string; name: string; logo_path: string | null };
};

/** The line under the document that names the product, unless the operator turned it off. */
export function productFooter(env: Record<string, string | undefined>, productName: string): string | null {
  if (env.DOCUMENT_FOOTER?.trim() === "0") return null;
  return `Sent with ${productName}`;
}

/** "Invoice 1042" or "Estimate 17". */
export function documentTitle(d: Pick<DocumentPayload, "kind" | "number">): string {
  return `${d.kind === "invoice" ? "Invoice" : "Estimate"} ${d.number}`;
}

/** The file name of the PDF: "Invoice-1042.pdf", letters, digits and dashes only. */
export function pdfFileName(d: Pick<DocumentPayload, "kind" | "number">): string {
  const n = d.number.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "document";
  return `${d.kind === "invoice" ? "Invoice" : "Estimate"}-${n}.pdf`;
}
