// "Roll up to parent" in the reports that list clients. A parent client's row totals its own
// figures and each child's, and keeps them under it, its own row first; a client without a parent
// or children keeps its row as it was. Figures are summed field by field; a field that is null on
// every row it sums stays null (such as cost for a role that does not see it).

export type Figures = Record<string, number | null>;

export type RollupRow<F extends Figures> = { key: string; label: string; figures: F };

export type RolledRow<F extends Figures> = RollupRow<F> & {
  /** The rows totalled into this one: the parent's own row first, then its children. Empty for a client with no children. */
  children: RollupRow<F>[];
};

function sum<F extends Figures>(rows: RollupRow<F>[]): F {
  const out: Figures = {};
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.figures)) {
      if (v === null) {
        if (!(k in out)) out[k] = null;
      } else {
        out[k] = (out[k] ?? 0) + v;
      }
    }
  }
  return out as F;
}

/**
 * Rows keyed by client, rolled up to their parents. parentOf maps a child client to its parent;
 * parentLabels names parents that have no row of their own. The result keeps the order of the
 * first row seen for each top-level client.
 */
export function rollUpToParents<F extends Figures>(
  rows: RollupRow<F>[],
  parentOf: Map<string, string>,
  parentLabels: Map<string, string>,
): RolledRow<F>[] {
  const order: string[] = [];
  const own = new Map<string, RollupRow<F>>();
  const kids = new Map<string, RollupRow<F>[]>();
  for (const row of rows) {
    const parent = parentOf.get(row.key);
    const top = parent ?? row.key;
    if (!own.has(top) && !kids.has(top)) order.push(top);
    if (parent) kids.set(parent, [...(kids.get(parent) ?? []), row]);
    else own.set(row.key, row);
  }
  return order.map((key) => {
    const self = own.get(key);
    const children = kids.get(key) ?? [];
    if (children.length === 0) return { ...self!, children: [] };
    const members = self ? [self, ...children] : children;
    return { key, label: self?.label ?? parentLabels.get(key) ?? "", figures: sum(members), children: members };
  });
}

/** The way a child client is named where a list groups by client: "Brand A, under Agency". */
export function childClientName(child: string, parent: string | null | undefined): string {
  return parent ? `${child}, under ${parent}` : child;
}
