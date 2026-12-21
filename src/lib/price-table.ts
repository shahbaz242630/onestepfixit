/**
 * Public price list for a service page, derived entirely from src/data/pricing.json
 * through the same quote() the booking form and the server use, so the prices on
 * /{service}/details can never disagree with what the customer is charged.
 *
 * How the table is built (no per-service code, no numbers in here):
 *  - "dimensions" are the options that change the price or the line label:
 *    choice fields (without the free-survey options) and int fields used in a
 *    `match` price (their presets). Options that change nothing (e.g. apartment
 *    vs villa for AC cleaning) are dropped.
 *  - int fields used by `perUnit` / `multiplyBy` are shown once, "per unit".
 *  - bool fields with a `flag` line are add-ons (+ AED x).
 *  - options with quote:true are listed as "free survey, then a fixed quote".
 *  - when the last dimension is a 2–3 option choice and there are several rows,
 *    the rows become a matrix (e.g. painting: size × same/different colours).
 */
import { PRICING, quote, vatOf, type FieldDef, type Scalar, type ServiceDef } from './pricing.ts';

export interface PriceRow {
  label: string;
  fils: number;
}

export interface PriceMatrix {
  columns: string[];
  rows: { label: string; fils: (number | null)[] }[];
}

export interface AddOn {
  label: string;
  fils: number;
  perUnit: boolean;
}

export interface SurveyOption {
  /** the question, e.g. "Property type" */
  field: string;
  /** the answer that needs a survey, e.g. "Villa" */
  label: string;
  hint?: string;
}

export type PriceTableData =
  | { mode: 'quote'; note?: string }
  | {
      mode: 'book';
      note?: string;
      rows: PriceRow[];
      matrix: PriceMatrix | null;
      addOns: AddOn[];
      /** shown in the table, not booked online */
      others: PriceRow[];
      survey: SurveyOption[];
      vatPercent: number;
    };

const PLACEHOLDER_TAIL = /,?\s*\{[^}]+\}.*$/;

/** "AC cleaning, {units} × AED 250" → "AC cleaning, per unit" */
function perUnitLabel(label: string): string {
  return `${label.replace(PLACEHOLDER_TAIL, '').trim()}, per unit`;
}

function unitFields(svc: ServiceDef): Set<string> {
  const s = new Set<string>();
  for (const l of svc.lines) {
    if (l.type === 'perUnit' && l.field) s.add(l.field);
    if (l.type === 'flag' && l.multiplyBy) s.add(l.multiplyBy);
  }
  return s;
}

function matchFields(svc: ServiceDef): Set<string> {
  const s = new Set<string>();
  for (const l of svc.lines) {
    if (l.type !== 'match') continue;
    for (const c of l.cases ?? []) {
      Object.keys(c.if).forEach((k) => s.add(k));
      if (c.linear) s.add(c.linear.field);
    }
  }
  return s;
}

/** Values a field can take in the public table. */
function valuesFor(f: FieldDef, units: Set<string>, matched: Set<string>): Scalar[] | null {
  if (f.type === 'choice') return (f.options ?? []).filter((o) => !o.quote).map((o) => o.value);
  if (f.type === 'int') {
    if (units.has(f.name)) return [Math.max(1, f.min ?? 1)];
    if (matched.has(f.name)) return f.presets?.length ? f.presets : [f.default ?? f.min ?? 1];
    return [f.default ?? f.min ?? 1];
  }
  return null; // bools are add-ons
}

function linesFor(slug: string, svc: ServiceDef, sel: Record<string, Scalar>) {
  // all bools are false here, so add-on (flag) lines are absent
  const q = quote(slug, sel);
  if (q.mode !== 'book') return null;
  const perUnitDefs = svc.lines.filter((l) => l.type === 'perUnit');
  return {
    selections: q.selections,
    lines: q.lines.map((line) => {
      const def = perUnitDefs.find((d) => {
        const prefix = d.label.replace(PLACEHOLDER_TAIL, '').trim();
        return prefix !== '' && line.label.startsWith(prefix);
      });
      return def ? { ...line, label: perUnitLabel(def.label), amountFils: def.unitFils ?? line.amountFils } : line;
    }),
  };
}

function commonPrefix(labels: string[]): string {
  if (labels.length < 2) return '';
  let p = labels[0];
  for (const l of labels.slice(1)) while (!l.startsWith(p)) p = p.slice(0, -1);
  // cut back to a word boundary and drop trailing punctuation
  if (!labels.every((l) => l.length === p.length || /[\s,–-]/.test(l[p.length] ?? ' ') || /[\s,]$/.test(p))) {
    p = p.replace(/\S+$/, '');
  }
  return p.replace(/[\s,:–-]+$/, '').trim();
}

export function priceTable(slug: string): PriceTableData | null {
  const svc = PRICING.services[slug];
  if (!svc) return null;
  if (svc.mode === 'quote') return { mode: 'quote', note: svc.note };

  const units = unitFields(svc);
  const matched = matchFields(svc);
  const base = quote(slug, {}).selections;

  // 1. enumerate every combination of table values, in field order
  let combos: Record<string, Scalar>[] = [{}];
  for (const f of svc.fields) {
    const values = valuesFor(f, units, matched);
    if (!values) continue;
    combos = combos.flatMap((c) => values.map((v) => ({ ...c, [f.name]: v })));
  }

  // 2. price each one; normalisation drops fields that don't apply → dedupe
  const seen = new Map<string, { selections: Record<string, Scalar>; label: string; fils: number }>();
  for (const c of combos) {
    let r: ReturnType<typeof linesFor>;
    try {
      r = linesFor(slug, svc, c);
    } catch {
      continue; // e.g. a combination that is not offered
    }
    if (!r || r.lines.length === 0) continue;
    const key = JSON.stringify(r.selections);
    if (seen.has(key)) continue;
    seen.set(key, {
      selections: r.selections,
      label: r.lines.map((l) => l.label).join(' + '),
      fils: r.lines.reduce((s, l) => s + l.amountFils, 0),
    });
  }

  // 3. drop dimensions that change neither price nor label
  const priced = [...seen.values()];
  const dims = svc.fields.filter((f) => {
    if (f.type === 'bool') return false;
    const groups = new Map<string, Set<string>>();
    for (const p of priced) {
      if (!(f.name in p.selections)) continue;
      const rest = JSON.stringify({ ...p.selections, [f.name]: null });
      if (!groups.has(rest)) groups.set(rest, new Set());
      groups.get(rest)!.add(`${p.label}|${p.fils}`);
    }
    return [...groups.values()].some((g) => g.size > 1);
  });
  const keep = new Map<string, PriceRow>();
  for (const p of priced) {
    const key = JSON.stringify(dims.map((d) => p.selections[d.name] ?? null));
    if (!keep.has(key)) keep.set(key, { label: p.label, fils: p.fils });
  }
  const rows = [...keep.values()];

  // 4. matrix when the last dimension is a small choice and there are several rows
  let matrix: PriceMatrix | null = null;
  const last = dims[dims.length - 1];
  if (last?.type === 'choice' && dims.length >= 2) {
    const cols = (last.options ?? []).filter((o) => !o.quote);
    if (cols.length >= 2 && cols.length <= 3) {
      const byRow = new Map<string, Map<Scalar, { label: string; fils: number }>>();
      for (const p of priced) {
        if (!(last.name in p.selections)) continue;
        const rk = JSON.stringify(dims.slice(0, -1).map((d) => p.selections[d.name] ?? null));
        if (!byRow.has(rk)) byRow.set(rk, new Map());
        byRow.get(rk)!.set(p.selections[last.name], { label: p.label, fils: p.fils });
      }
      if (byRow.size >= 2) {
        const mrows = [...byRow.values()].map((m) => {
          const cells = cols.map((c) => m.get(c.value) ?? null);
          const label = commonPrefix(cells.filter(Boolean).map((c) => c!.label)) || cells.find(Boolean)!.label;
          return { label, fils: cells.map((c) => (c ? c.fils : null)) };
        });
        // smallest job first (e.g. studio before 1-bedroom)
        const first = (r: { fils: (number | null)[] }) => r.fils.find((f) => f !== null) ?? 0;
        mrows.sort((a, b) => first(a) - first(b));
        matrix = { columns: cols.map((c) => c.label), rows: mrows };
      }
    }
  }

  // 5. add-ons: price difference of switching each applicable bool on
  const addOns: AddOn[] = [];
  const baseSel: Record<string, Scalar> = { ...base };
  for (const u of units) if (u in baseSel) baseSel[u] = 1;
  const baseQ = quote(slug, baseSel);
  for (const l of svc.lines) {
    if (l.type !== 'flag' || !l.field || !(l.field in base)) continue;
    const on = quote(slug, { ...baseSel, [l.field]: true });
    const fils = on.subtotalFils - baseQ.subtotalFils;
    if (fils <= 0) continue;
    const perUnit = Boolean(l.multiplyBy);
    addOns.push({ label: l.label.replace(PLACEHOLDER_TAIL, '').trim(), fils, perUnit });
  }

  // 6. options that switch to a free survey
  const survey: SurveyOption[] = [];
  for (const f of svc.fields) {
    for (const o of f.options ?? []) {
      if (o.quote) survey.push({ field: f.label, label: o.label, hint: o.hint });
    }
  }

  return {
    mode: 'book',
    note: svc.note,
    rows,
    matrix,
    addOns,
    others: (svc.otherPrices ?? []).map((o) => ({ label: o.label, fils: o.amountFils })),
    survey,
    vatPercent: PRICING.vatBasisPoints / 100,
  };
}

/** Whole dirhams without decimals, otherwise two decimals: 25000 → "250", 12345 → "123.45". */
export function aed(fils: number): string {
  const whole = Math.floor(fils / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fils % 100 === 0 ? whole : `${whole}.${String(fils % 100).padStart(2, '0')}`;
}

/**
 * Price including VAT, in fils. UAE law: prices shown to consumers must include VAT
 * (VAT Decree-Law 8/2017 Art. 38; Cabinet Decision 52/2017 Art. 27). pricing.json stays
 * ex-VAT (the server charges subtotal + VAT from it); everything SHOWN leads with this.
 * Same rounding as the checkout (vatOf), so a single item's total = what Stripe charges.
 */
export function inclVat(fils: number): number {
  return fils + vatOf(fils, PRICING.vatBasisPoints);
}

/** Lowest price shown in the public table (fils, excl. VAT), or null for quote-first services. */
export function minPriceFils(slug: string): number | null {
  const t = priceTable(slug);
  if (!t || t.mode !== 'book') return null;
  const all = [...t.rows.map((r) => r.fils), ...(t.matrix?.rows.flatMap((r) => r.fils) ?? [])].filter(
    (f): f is number => typeof f === 'number' && f > 0,
  );
  return all.length ? Math.min(...all) : null;
}
