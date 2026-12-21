/**
 * Booking price calculation — browser side.
 *
 * The SAME algorithm lives in server/lib/Pricing.php, which decides what the
 * customer is actually charged. This file only drives the live price shown
 * while the customer picks options. Both read src/data/pricing.json, and both
 * are tested against tests/fixtures/pricing-cases.json, so they cannot drift.
 * If you change the algorithm here, change it there too.
 *
 * Money is integer fils everywhere (1 AED = 100 fils). Never use floats.
 *
 * pricing.json schema
 * -------------------
 * services.<slug>:
 *   mode       "book" (pay online) | "quote" (free survey request, no payment)
 *   fields[]   options the customer picks, normalised in array order:
 *     { name, type: "choice", default, options: [{ value, label, quote?, hint? }] }
 *     { name, type: "int", default, min, max, presets? }
 *     { name, type: "bool", default }
 *     when?    { field: value | [values] } — the field only applies when every
 *              listed (earlier) field currently has that value; otherwise it is
 *              dropped from the selection and its input is ignored.
 *     An option with quote:true turns the whole request into a free survey.
 *   lines[]    price lines, each with optional `when` and a `label` in which
 *              {field} is replaced by the selected option label / number:
 *     { type: "fixed",   amountFils }
 *     { type: "choice",  field, pricesFils: { optionValue: fils } }
 *     { type: "perUnit", field, unitFils }                      → unit × value
 *     { type: "flag",    field, amountFils, multiplyBy? }       → only if true
 *     { type: "match",   cases: [{ if, label?, amountFils }
 *                               | { if, label?, linear: { field, baseFils, perUnitFils, from } }] }
 *                        first case whose `if` matches wins;
 *                        linear = baseFils + perUnitFils × (value − from)
 * VAT = round-half-up(subtotal × vatBasisPoints / 10000).
 */
import pricingData from '../data/pricing.json' with { type: 'json' };

export type Scalar = string | number | boolean;
export type Condition = Record<string, Scalar | Scalar[]>;

export interface ChoiceOption {
  value: string;
  label: string;
  quote?: boolean;
  hint?: string;
}

export interface FieldDef {
  name: string;
  type: 'choice' | 'int' | 'bool';
  label: string;
  default?: Scalar;
  options?: ChoiceOption[];
  min?: number;
  max?: number;
  presets?: number[];
  when?: Condition;
}

export interface LineDef {
  type: 'fixed' | 'choice' | 'perUnit' | 'flag' | 'match';
  label: string;
  when?: Condition;
  field?: string;
  amountFils?: number;
  unitFils?: number;
  multiplyBy?: string;
  pricesFils?: Record<string, number>;
  cases?: MatchCase[];
}

export interface MatchCase {
  if: Condition;
  label?: string;
  amountFils?: number;
  linear?: { field: string; baseFils: number; perUnitFils: number; from: number };
}

export interface ServiceDef {
  name: string;
  mode: 'book' | 'quote';
  note?: string;
  /** Prices shown in the public table but not booked online (e.g. a repair call-out visit). */
  otherPrices?: { label: string; amountFils: number }[];
  notesRequired?: boolean;
  notesLabel?: string;
  hours?: { from: string; to: string };
  fields: FieldDef[];
  lines: LineDef[];
}

export interface PricingData {
  schemaVersion: number;
  currency: string;
  vatBasisPoints: number;
  vatLabel: string;
  bookingWindow: { maxDaysAhead: number; defaultHours: { from: string; to: string } };
  services: Record<string, ServiceDef>;
}

export interface QuoteLine {
  label: string;
  amountFils: number;
}

export interface Quote {
  service: string;
  mode: 'book' | 'quote';
  selections: Record<string, Scalar>;
  lines: QuoteLine[];
  subtotalFils: number;
  vatFils: number;
  totalFils: number;
}

export type PricingErrorCode = 'unknown_service' | 'unknown_option' | 'invalid_option' | 'config';

export class PricingError extends Error {
  code: PricingErrorCode;
  field: string | undefined;
  constructor(code: PricingErrorCode, message: string, field?: string) {
    super(message);
    this.name = 'PricingError';
    this.code = code;
    this.field = field;
  }
}

export const PRICING = pricingData as unknown as PricingData;

const MAX_SAFE_FILS = 1_000_000_000; // AED 10 million: far above any real booking

function matches(cond: Condition | undefined, values: Record<string, Scalar>): boolean {
  if (!cond) return true;
  for (const [key, want] of Object.entries(cond)) {
    if (!(key in values)) return false;
    const have = values[key];
    if (Array.isArray(want) ? !want.includes(have) : have !== want) return false;
  }
  return true;
}

function normaliseChoice(field: FieldDef, raw: unknown): string {
  const options = field.options ?? [];
  if (typeof raw !== 'string' || !options.some((o) => o.value === raw)) {
    throw new PricingError('invalid_option', `Invalid value for ${field.name}`, field.name);
  }
  return raw;
}

function normaliseInt(field: FieldDef, raw: unknown): number {
  let n: number;
  if (typeof raw === 'number' && Number.isInteger(raw)) n = raw;
  else if (typeof raw === 'string' && /^[0-9]{1,6}$/.test(raw)) n = Number(raw);
  else throw new PricingError('invalid_option', `Invalid number for ${field.name}`, field.name);
  if (n < (field.min ?? 0) || n > (field.max ?? 0)) {
    throw new PricingError('invalid_option', `${field.name} out of range`, field.name);
  }
  return n;
}

function normaliseBool(field: FieldDef, raw: unknown): boolean {
  if (raw === true || raw === 1 || raw === '1' || raw === 'on' || raw === 'true') return true;
  if (raw === false || raw === 0 || raw === '0' || raw === 'off' || raw === 'false') return false;
  throw new PricingError('invalid_option', `Invalid value for ${field.name}`, field.name);
}

function isMissing(raw: unknown): boolean {
  return raw === undefined || raw === null || raw === '';
}

/** Validate and complete the customer's selections. Unknown keys are rejected. */
export function normaliseSelections(
  service: ServiceDef,
  input: Record<string, unknown>,
): Record<string, Scalar> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new PricingError('invalid_option', 'Selections must be an object');
  }
  const known = new Set(service.fields.map((f) => f.name));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new PricingError('unknown_option', `Unknown option ${key}`, key);
  }
  const out: Record<string, Scalar> = {};
  for (const field of service.fields) {
    if (!matches(field.when, out)) continue;
    let raw: unknown = input[field.name];
    if (isMissing(raw)) {
      if (field.type === 'bool') raw = false;
      else if (field.default !== undefined) raw = field.default;
      else throw new PricingError('invalid_option', `Missing ${field.name}`, field.name);
    }
    if (field.type === 'choice') out[field.name] = normaliseChoice(field, raw);
    else if (field.type === 'int') out[field.name] = normaliseInt(field, raw);
    else if (field.type === 'bool') out[field.name] = normaliseBool(field, raw);
    else throw new PricingError('config', `Unknown field type for ${field.name}`);
  }
  return out;
}

function display(service: ServiceDef, name: string, values: Record<string, Scalar>): string {
  if (!(name in values)) return '';
  const value = values[name];
  const field = service.fields.find((f) => f.name === name);
  if (field?.type === 'choice') return field.options?.find((o) => o.value === value)?.label ?? String(value);
  if (field?.type === 'bool') return value ? 'Yes' : 'No';
  return String(value);
}

function render(service: ServiceDef, label: string, values: Record<string, Scalar>): string {
  return label.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => display(service, name, values));
}

function intValue(values: Record<string, Scalar>, name: string | undefined): number {
  const v = name === undefined ? undefined : values[name];
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new PricingError('config', `Field ${name} is not a number`);
  return v;
}

function checkFils(n: unknown): number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_SAFE_FILS) {
    throw new PricingError('config', 'Bad amount in pricing data');
  }
  return n;
}

function lineAmount(line: LineDef, values: Record<string, Scalar>): { amount: number; label: string } | null {
  switch (line.type) {
    case 'fixed':
      return { amount: checkFils(line.amountFils), label: line.label };
    case 'choice': {
      const v = line.field === undefined ? undefined : values[line.field];
      const price = typeof v === 'string' ? line.pricesFils?.[v] : undefined;
      if (price === undefined) throw new PricingError('config', `No price for ${line.field}=${String(v)}`);
      return { amount: checkFils(price), label: line.label };
    }
    case 'perUnit':
      return { amount: checkFils(checkFils(line.unitFils) * intValue(values, line.field)), label: line.label };
    case 'flag': {
      if (line.field === undefined || values[line.field] !== true) return null;
      const mult = line.multiplyBy === undefined ? 1 : intValue(values, line.multiplyBy);
      return { amount: checkFils(checkFils(line.amountFils) * mult), label: line.label };
    }
    case 'match': {
      for (const c of line.cases ?? []) {
        if (!matches(c.if, values)) continue;
        const label = c.label ?? line.label;
        if (c.linear) {
          const { field, baseFils, perUnitFils, from } = c.linear;
          const amount = checkFils(baseFils) + checkFils(perUnitFils) * (intValue(values, field) - from);
          return { amount: checkFils(amount), label };
        }
        return { amount: checkFils(c.amountFils), label };
      }
      throw new PricingError('config', 'No price case matched');
    }
    default:
      throw new PricingError('config', 'Unknown line type');
  }
}

/** VAT in fils, rounded half up. */
export function vatOf(subtotalFils: number, basisPoints: number): number {
  return Math.floor((subtotalFils * basisPoints + 5000) / 10000);
}

/** Price a booking against the given pricing data. Throws PricingError. */
export function quoteWith(data: PricingData, serviceSlug: string, selections: Record<string, unknown>): Quote {
  const service = Object.prototype.hasOwnProperty.call(data.services, serviceSlug)
    ? data.services[serviceSlug]
    : undefined;
  if (!service) throw new PricingError('unknown_service', 'Unknown service');
  const values = normaliseSelections(service, selections);

  let mode: 'book' | 'quote' = service.mode;
  if (mode === 'book') {
    for (const field of service.fields) {
      if (field.type !== 'choice' || !(field.name in values)) continue;
      if (field.options?.find((o) => o.value === values[field.name])?.quote) mode = 'quote';
    }
  }
  if (mode === 'quote') {
    return { service: serviceSlug, mode, selections: values, lines: [], subtotalFils: 0, vatFils: 0, totalFils: 0 };
  }

  const lines: QuoteLine[] = [];
  for (const line of service.lines) {
    if (!matches(line.when, values)) continue;
    const result = lineAmount(line, values);
    if (result && result.amount > 0) lines.push({ label: render(service, result.label, values), amountFils: result.amount });
  }
  const subtotalFils = lines.reduce((sum, l) => sum + l.amountFils, 0);
  if (subtotalFils <= 0 || subtotalFils > MAX_SAFE_FILS) throw new PricingError('config', 'Booking has no price');
  const vatFils = vatOf(subtotalFils, data.vatBasisPoints);
  return { service: serviceSlug, mode, selections: values, lines, subtotalFils, vatFils, totalFils: subtotalFils + vatFils };
}

/** Price a booking with the site's pricing.json. */
export function quote(serviceSlug: string, selections: Record<string, unknown>): Quote {
  return quoteWith(PRICING, serviceSlug, selections);
}

/** "1,234.50" for 123450 fils. */
export function formatAed(fils: number): string {
  const sign = fils < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(fils));
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${whole}.${String(abs % 100).padStart(2, '0')}`;
}
