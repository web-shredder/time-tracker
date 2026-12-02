// Totals of an invoice or estimate, in whole cents, computed exactly with integers. The twin of
// app.document_totals and the line amount rule in migration 0053; the database recomputes and
// stores the same figures, and the editor shows these while a person types.
//
//   line amount = round(quantity x unit price)
//   discount    = round(subtotal x discount%)
//   tax         = round(taxed lines x (1 - discount%) x tax%)
//   tax2        = round(taxed2 lines x (1 - discount%) x tax2%
//                       + [compound] lines taxed by both x (1 - discount%) x tax% x tax2%)
//   total       = subtotal - discount + tax + tax2
//
// Rounding is half away from zero, as Postgres rounds numeric. Quantities carry up to 4 decimals,
// unit prices up to 2 decimals of a cent ($0.655 is 65.5 cents), percents up to 4 decimals.

export type Percent = number | null | undefined;

/** n / d rounded half away from zero. */
export function roundDiv(n: bigint, d: bigint): bigint {
  if (d === BigInt(0)) throw new Error("roundDiv: division by zero");
  const negative = n < BigInt(0) !== d < BigInt(0);
  const a = n < BigInt(0) ? -n : n;
  const b = d < BigInt(0) ? -d : d;
  const q = (BigInt(2) * a + b) / (BigInt(2) * b);
  return negative ? -q : q;
}

/** A decimal number as an integer scaled by 10^places, refusing more places than allowed. */
export function scaled(value: number | string, places: number): bigint {
  const text = typeof value === "number" ? numberText(value) : value.trim();
  const m = /^(-)?(\d*)(?:\.(\d*))?$/.exec(text);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) throw new Error(`Not a number: ${value}`);
  const frac = (m[3] ?? "").replace(/0+$/, "");
  if (frac.length > places) throw new Error(`More than ${places} decimals: ${value}`);
  const digits = BigInt((m[2] || "0") + frac.padEnd(places, "0"));
  return m[1] ? -digits : digits;
}

/** A float as plain decimal text, without exponent and without binary noise past 10 places. */
function numberText(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Not a finite number: ${n}`);
  return Number(n.toFixed(10)).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 10 });
}

/** round(quantity x unit price in cents), in cents. */
export function lineAmount(quantity: number | string, unitPriceCents: number | string): number {
  return Number(roundDiv(scaled(quantity, 4) * scaled(unitPriceCents, 2), BigInt(1_000_000)));
}

export type TotalsLine = { amountCents: number; taxed: boolean; taxed2: boolean };

export type DocumentPercents = {
  discountPercent?: Percent;
  taxPercent?: Percent;
  tax2Percent?: Percent;
  compoundTax?: boolean;
};

export type DocumentTotals = {
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  tax2Cents: number;
  totalCents: number;
};

const pct = (p: Percent) => (p === null || p === undefined ? BigInt(0) : scaled(p, 4));

export function documentTotals(lines: TotalsLine[], p: DocumentPercents): DocumentTotals {
  let sub = BigInt(0);
  let taxed = BigInt(0);
  let taxed2 = BigInt(0);
  let both = BigInt(0);
  for (const l of lines) {
    const a = BigInt(Math.round(l.amountCents));
    sub += a;
    if (l.taxed) taxed += a;
    if (l.taxed2) taxed2 += a;
    if (l.taxed && l.taxed2) both += a;
  }
  const M = BigInt(1_000_000); // percent x 10^4 over 10^6 is the fraction
  const d = pct(p.discountPercent);
  const t = pct(p.taxPercent);
  const t2 = pct(p.tax2Percent);
  const discount = roundDiv(sub * d, M);
  const tax = roundDiv(taxed * (M - d) * t, M * M);
  const tax2 = roundDiv(taxed2 * (M - d) * t2 * M + (p.compoundTax ? both * (M - d) * t * t2 : BigInt(0)), M * M * M);
  return {
    subtotalCents: Number(sub),
    discountCents: Number(discount),
    taxCents: Number(tax),
    tax2Cents: Number(tax2),
    totalCents: Number(sub - discount + tax + tax2),
  };
}

/** The revenue of one line: its amount less the document's discount share, rounded per line. */
export function lineRevenueCents(amountCents: number, discountPercent: Percent): number {
  const M = BigInt(1_000_000);
  return Number(roundDiv(BigInt(Math.round(amountCents)) * (M - pct(discountPercent)), M));
}

/** Parses a typed quantity ("1.5", "-2", "0.75"): up to 4 decimals. */
export function parseQuantity(text: string): { ok: true; value: string } | { ok: false; error: string } {
  const t = text.trim().replace(/,/g, "");
  if (!/^-?(\d+(\.\d{0,4})?|\.\d{1,4})$/.test(t)) return { ok: false, error: "Enter a quantity, like 1 or 7.5." };
  const n = Number(t);
  if (Math.abs(n) > 100_000_000) return { ok: false, error: "Enter a quantity under 100,000,000." };
  return { ok: true, value: t };
}

/** Parses a typed unit price in dollars ("150", "$1,500.00", "-20", "0.655") as cents with up to 2 decimals. */
export function parseUnitPrice(text: string): { ok: true; cents: string } | { ok: false; error: string } {
  const t = text.trim().replace(/^(-?)\$\s*/, "$1").replace(/,(?=\d{3}(\D|$))/g, "");
  if (!/^-?(\d+(\.\d{0,4})?|\.\d{1,4})$/.test(t)) return { ok: false, error: "Enter a price, like 150 or 0.655." };
  const cents = scaled(t, 4); // dollars x 10^4 = cents x 10^2
  if ((cents < BigInt(0) ? -cents : cents) > BigInt(100_000_000_000_00)) return { ok: false, error: "Enter a price under $1,000,000,000." };
  const negative = cents < BigInt(0);
  const abs = negative ? -cents : cents;
  const whole = abs / BigInt(100);
  const frac = abs % BigInt(100);
  const value = frac === BigInt(0) ? `${whole}` : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
  return { ok: true, cents: negative ? `-${value}` : value };
}

/** Parses a typed percent ("8.25", "10%") with up to 4 decimals; empty is none. */
export function parsePercent(text: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const t = text.trim().replace(/%$/, "").trim();
  if (t === "") return { ok: true, value: null };
  if (!/^(\d{1,3}(\.\d{0,4})?|\.\d{1,4})$/.test(t)) return { ok: false, error: "Enter a percent from 0 to 100, like 8.25." };
  const n = Number(t);
  if (n > 100) return { ok: false, error: "Enter a percent from 0 to 100." };
  return { ok: true, value: n };
}

/** Cents in a currency: "$1,500.00", "€80.50". */
export function formatCurrency(cents: number, currency = "USD"): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

/** A unit price in cents (up to 2 decimals of a cent) as dollars: 15000 is "150.00", 65.5 is "0.655". */
export function unitPriceText(cents: number | string): string {
  const v = scaled(String(cents), 2); // cents x 100
  const negative = v < BigInt(0);
  const abs = negative ? -v : v;
  const dollars = abs / BigInt(10_000);
  let frac = String(abs % BigInt(10_000)).padStart(4, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${negative ? "-" : ""}${dollars.toLocaleString("en-US")}.${frac}`;
}

/** A quantity as text without trailing zeros: "1.5", "10", "0.6667". */
export function quantityText(q: number | string): string {
  const v = scaled(String(q), 4);
  const negative = v < BigInt(0);
  const abs = negative ? -v : v;
  const whole = abs / BigInt(10_000);
  const frac = String(abs % BigInt(10_000)).padStart(4, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}
