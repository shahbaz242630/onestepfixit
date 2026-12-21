/**
 * Progressive enhancement for <BookingForm>. Without JS the form still posts
 * and the server prices it; with JS the customer sees the live price, only the
 * options that apply, and the right button (pay vs. free survey).
 *
 * The price shown here is informational: /api/checkout.php recalculates it
 * from the same pricing.json and that is what Stripe charges.
 */
import { quote, formatAed, PRICING, PricingError, type Quote } from '../../lib/pricing';

const ERROR_TEXT: Record<string, string> = {
  validation: 'Please check the highlighted fields and try again.',
  invalid_options: 'Please choose your options again.',
  unknown_service: 'Please choose your options again.',
  rate_limited: 'Too many attempts. Please wait a few minutes, or call or WhatsApp us.',
  payment_unavailable: 'Online payment is not available right now. Please try again shortly, or call or WhatsApp us.',
  send_failed: 'We could not send your request. Please try again, or call or WhatsApp us.',
};

const DUBAI_TZ = 'Asia/Dubai';

function dubaiDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: DUBAI_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function readSelections(form: HTMLFormElement): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of Array.from(form.elements)) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) continue;
    const m = /^opt\[([A-Za-z0-9_]+)\]$/.exec(el.name);
    if (!m || el.disabled) continue;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') out[m[1]] = el.checked ? '1' : '0';
    else if (el instanceof HTMLInputElement && el.type === 'radio') {
      if (el.checked) out[m[1]] = el.value;
    } else out[m[1]] = el.value;
  }
  return out;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

export function initBookingForm(form: HTMLFormElement): void {
  const slug = form.dataset.service ?? '';
  const service = PRICING.services[slug];
  if (!service) return;

  const summary = form.querySelector<HTMLElement>('[data-summary]');
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  const status = form.querySelector<HTMLElement>('[data-status]');
  const date = form.querySelector<HTMLInputElement>('input[name="date"]');
  const payNote = form.querySelector<HTMLElement>('[data-pay-note]');
  const surveyNote = form.querySelector<HTMLElement>('[data-survey-note]');

  // Date limits in Dubai time (the static page cannot know "today").
  if (date) {
    date.min = dubaiDate(0);
    date.max = dubaiDate(PRICING.bookingWindow.maxDaysAhead);
    if (!date.value) date.value = dubaiDate(1);
  }

  let current: Quote | null = null;

  function render(): void {
    // Show only fields that apply to the current choices; disabled inputs are not submitted.
    let q: Quote | null = null;
    try {
      q = quote(slug, readSelections(form));
    } catch (e) {
      if (!(e instanceof PricingError)) throw e;
    }
    // Two passes: a field revealed by the first pass may change applicability of later ones.
    for (let pass = 0; pass < 2; pass++) {
      const applies = q ? new Set(Object.keys(q.selections)) : null;
      for (const wrap of Array.from(form.querySelectorAll<HTMLElement>('[data-field]'))) {
        const on = applies === null || applies.has(wrap.dataset.field ?? '');
        wrap.hidden = !on;
        for (const input of Array.from(wrap.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select'))) input.disabled = !on;
      }
      try {
        q = quote(slug, readSelections(form));
      } catch (e) {
        if (!(e instanceof PricingError)) throw e;
        q = null;
      }
    }
    current = q;

    const isQuote = q?.mode === 'quote';
    form.action = isQuote ? '/api/quote.php' : '/api/checkout.php';
    if (submit) submit.textContent = isQuote ? 'Request a free survey' : 'Continue to secure payment';
    if (payNote) payNote.hidden = isQuote;
    if (surveyNote) surveyNote.hidden = !isQuote;

    if (!summary) return;
    summary.replaceChildren();
    if (!q) {
      summary.append(el('p', 'Choose your options to see the price.'));
      return;
    }
    if (isQuote) {
      summary.append(el('p', 'Free survey. We visit, then send you a fixed written quote. Nothing to pay now.', 'osf-summary__free'));
      return;
    }
    const table = el('table', undefined, 'osf-summary__table');
    const caption = el('caption', 'Price summary');
    caption.className = 'osf-visually-hidden';
    table.append(caption);
    const body = el('tbody');
    const row = (label: string, fils: number, cls?: string) => {
      const tr = el('tr', undefined, cls);
      const th = el('th', label);
      th.scope = 'row';
      tr.append(th, el('td', `AED ${formatAed(fils)}`));
      body.append(tr);
    };
    for (const line of q.lines) row(line.label, line.amountFils);
    row('Subtotal', q.subtotalFils, 'osf-summary__sub');
    row(PRICING.vatLabel, q.vatFils);
    row('Total', q.totalFils, 'osf-summary__total');
    table.append(body);
    summary.append(table);
  }

  form.addEventListener('change', render);
  form.addEventListener('input', (e) => {
    if (e.target instanceof HTMLSelectElement || (e.target instanceof HTMLInputElement && e.target.name.startsWith('opt['))) render();
  });

  form.addEventListener('submit', (e) => {
    if (!current) {
      e.preventDefault();
      if (status) status.textContent = ERROR_TEXT.invalid_options;
      return;
    }
    if (submit) {
      submit.disabled = true;
      submit.textContent = current.mode === 'quote' ? 'Sending…' : 'Opening secure payment…';
    }
  });
  // Coming back from Stripe with the Back button restores the page from cache: re-enable.
  window.addEventListener('pageshow', () => {
    if (submit) submit.disabled = false;
    render();
  });

  // Messages passed back by the server (?error=…&fields=…, ?cancelled=1).
  const params = new URLSearchParams(window.location.search);
  const error = params.get('error');
  if (status && error) status.textContent = (Object.hasOwn(ERROR_TEXT, error) ? ERROR_TEXT[error] : ERROR_TEXT.validation);
  else if (status && params.get('cancelled') === '1') status.textContent = 'Payment cancelled. Nothing was charged. You can change your booking and try again.';
  for (const name of (params.get('fields') ?? '').split(',')) {
    if (!/^[a-z]+$/.test(name)) continue;
    const input = form.querySelector<HTMLInputElement>(`[name="${name}"]`);
    input?.setAttribute('aria-invalid', 'true');
  }

  render();
}

for (const form of Array.from(document.querySelectorAll<HTMLFormElement>('form[data-osf-booking]'))) {
  initBookingForm(form);
}
