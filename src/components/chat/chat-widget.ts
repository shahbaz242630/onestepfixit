/**
 * Chat panel for <ChatWidget>. Loaded on the first click of the launcher
 * (dynamic import), never with the page.
 *
 * - Talks only to the same-origin endpoint (default /api/chat.php).
 * - Keeps the conversation in sessionStorage only (gone when the tab closes).
 * - Renders replies through chat-format.ts: no innerHTML of model text.
 * - Accessible dialog: focus moves in and is trapped, Esc closes and returns
 *   focus to the launcher, new replies are announced (aria-live).
 */
import { formatReply } from './chat-format';

type Role = 'user' | 'assistant';
interface Msg {
  role: Role;
  content: string;
}

const STORE = 'osf-chat-v1';
const DISABLED = 'osf-chat-disabled';
const WA = 'https://wa.me/971503699774';
const MAX_USER = 1000;
const MAX_ASSISTANT = 4000;
const MAX_MESSAGES = 20;
const MAX_TOTAL = 12000;

/**
 * Every visible string. English here; translated pages pass their own set as JSON in the
 * launcher's data-i18n attribute (ChatWidget.astro, from src/i18n/ui/<lang>.json).
 */
const EN = {
  title: 'One Step Fix It assistant',
  close: 'Close chat',
  conversation: 'Conversation',
  yourMessage: 'Your message',
  placeholder: 'Type your question…',
  send: 'Send',
  typing: 'Assistant is typing',
  greeting: "Hi! I'm the One Step Fix It assistant. Ask me about our services, prices or booking.",
  // AI disclosure at the start of every session (Anthropic Usage Policy) + link to the privacy policy.
  privacy: "You're chatting with an AI assistant, not a person. Messages are sent to our AI provider to answer you; we don't keep transcripts. Don't share card details. ",
  privacyLink: 'Privacy policy',
  privacyHref: '/privacy-policy#our-chat-assistant',
  offline: 'Sorry, I could not reach the assistant. Please check your connection, or WhatsApp us at https://wa.me/971503699774.',
  notAvailable: 'Chat is not available right now. Please WhatsApp us at https://wa.me/971503699774 or call +971 50 369 9774.',
  waText: 'Hi, I have a question about your services.',
  chips: [
    { label: 'Prices', send: 'What are your prices?' },
    { label: 'Renovation quote', send: "I'd like a quote for a renovation." },
    { label: 'Emergency', send: 'I have an emergency at home.' },
    { label: 'Talk on WhatsApp' },
  ] as { label: string; send?: string }[],
};
type Strings = typeof EN;
let S: Strings = EN;

function stringsFrom(launcher: HTMLElement): Strings {
  try {
    const raw = launcher.dataset.i18n;
    if (!raw) return EN;
    const o = JSON.parse(raw) as Partial<Strings>;
    const chips = Array.isArray(o.chips) && o.chips.length === EN.chips.length ? o.chips : EN.chips;
    return { ...EN, ...o, chips };
  } catch {
    return EN;
  }
}

let ui: Panel | null = null;

/** Open (creating on first use) the chat panel. */
export function openChat(launcher: HTMLButtonElement, endpoint: string): void {
  if (!ui) S = stringsFrom(launcher);
  ui ??= new Panel(launcher, endpoint);
  ui.open();
}

function load(): Msg[] {
  try {
    const raw = sessionStorage.getItem(STORE);
    const data = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(data)) return [];
    return data.filter(
      (m): m is Msg =>
        !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.length > 0,
    );
  } catch {
    return [];
  }
}

function save(history: Msg[]): void {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(history));
  } catch {
    /* storage full or blocked: the chat still works for this page */
  }
}

function markDisabled(): void {
  try {
    sessionStorage.setItem(DISABLED, '1');
  } catch {
    /* ignore */
  }
}

/** Trim history to what the server accepts: starts with user, ≤ 20 messages, ≤ 12000 chars. */
function trimmed(history: Msg[]): Msg[] {
  let h = history.map((m) => ({ role: m.role, content: m.content.slice(0, m.role === 'user' ? MAX_USER : MAX_ASSISTANT) }));
  const total = () => h.reduce((n, m) => n + m.content.length, 0);
  while (h.length > 1 && (h.length > MAX_MESSAGES - 1 || total() > MAX_TOTAL - MAX_USER)) h = h.slice(2);
  while (h.length && h[0].role !== 'user') h = h.slice(1);
  return h;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Build safe DOM for a reply (text nodes, <strong>, <a>, <br> only). */
function renderReply(target: HTMLElement, text: string): void {
  for (const tok of formatReply(text)) {
    if (tok.t === 'text') target.append(document.createTextNode(tok.v));
    else if (tok.t === 'bold') target.append(el('strong', undefined, tok.v));
    else if (tok.t === 'br') target.append(el('br'));
    else {
      const a = el('a', undefined, tok.v);
      a.href = tok.href;
      if (tok.href.startsWith('https://')) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      target.append(a);
    }
  }
}

class Panel {
  private root: HTMLElement;
  private log: HTMLElement;
  private chips: HTMLElement;
  private input: HTMLTextAreaElement;
  private send: HTMLButtonElement;
  private live: HTMLElement;
  private closeBtn: HTMLButtonElement;
  private history: Msg[];
  private busy = false;
  private checked = false;
  private disabled = false;

  constructor(
    private launcher: HTMLButtonElement,
    private endpoint: string,
  ) {
    this.history = load();

    const id = 'osf-chat-title';
    this.root = el('div', 'osf-chat');
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', id);
    this.root.hidden = true;

    const head = el('div', 'osf-chat__head');
    const title = el('h2', 'osf-chat__title', S.title);
    title.id = id;
    const close = el('button', 'osf-chat__close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', S.close);
    close.addEventListener('click', () => this.close());
    this.closeBtn = close;
    head.append(title, close);

    this.log = el('div', 'osf-chat__log');
    this.log.setAttribute('role', 'log');
    this.log.setAttribute('aria-label', S.conversation);
    this.live = el('div', 'osf-chat-sr');
    this.live.setAttribute('aria-live', 'polite');
    this.live.setAttribute('aria-atomic', 'true');

    this.chips = el('div', 'osf-chat__chips');
    for (const c of S.chips) {
      if (!c.send) {
        const a = el('a', 'osf-chat__chip', c.label);
        a.href = `${WA}?text=${encodeURIComponent(S.waText)}`;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        this.chips.append(a);
      } else {
        const b = el('button', 'osf-chat__chip', c.label);
        b.type = 'button';
        b.addEventListener('click', () => void this.submit(c.send ?? c.label));
        this.chips.append(b);
      }
    }

    const form = el('form', 'osf-chat__form');
    const label = el('label', 'osf-chat-sr', S.yourMessage);
    label.htmlFor = 'osf-chat-input';
    this.input = el('textarea', 'osf-chat__input');
    this.input.id = 'osf-chat-input';
    this.input.rows = 1;
    this.input.maxLength = MAX_USER;
    this.input.placeholder = S.placeholder;
    this.input.autocomplete = 'off';
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    this.input.addEventListener('input', () => {
      this.input.style.height = 'auto';
      this.input.style.height = `${Math.min(this.input.scrollHeight, 120)}px`;
    });
    this.send = el('button', 'osf-chat__send', S.send);
    this.send.type = 'submit';
    form.append(label, this.input, this.send);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.submit(this.input.value);
    });

    const privacy = el('p', 'osf-chat__privacy', S.privacy);
    const policy = el('a', undefined, S.privacyLink);
    policy.href = S.privacyHref;
    privacy.append(policy);

    this.root.append(head, this.log, this.chips, form, privacy, this.live);
    this.root.addEventListener('keydown', (e) => this.onKey(e));
    document.body.append(this.root);

    this.bubble('assistant', S.greeting);
    for (const m of this.history) this.bubble(m.role, m.content);
    this.chips.hidden = this.history.length > 0;
  }

  open(): void {
    this.root.hidden = false;
    this.launcher.setAttribute('aria-expanded', 'true');
    this.launcher.hidden = true;
    this.input.focus();
    this.scroll();
    if (!this.checked) void this.ping();
  }

  close(): void {
    this.root.hidden = true;
    this.launcher.setAttribute('aria-expanded', 'false');
    if (this.disabled) {
      this.launcher.remove(); // chat is off: no button for the rest of the session
      return;
    }
    this.launcher.hidden = false;
    this.launcher.focus();
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.from(
      this.root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), textarea:not([disabled])'),
    ).filter((n) => n.offsetParent !== null || n === document.activeElement);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  private bubble(role: Role | 'note', text: string): HTMLElement {
    const b = el('div', `osf-chat__msg osf-chat__msg--${role}`);
    if (role === 'user') b.textContent = text;
    else renderReply(b, text);
    this.log.append(b);
    this.scroll();
    return b;
  }

  private announce(text: string): void {
    this.live.textContent = '';
    // next frame so screen readers notice the change
    requestAnimationFrame(() => {
      this.live.textContent = text;
    });
  }

  private scroll(): void {
    this.log.scrollTop = this.log.scrollHeight;
  }

  private setBusy(on: boolean): void {
    this.busy = on;
    this.send.disabled = on || this.disabled;
    this.input.disabled = this.disabled;
  }

  private turnOff(message: string): void {
    this.disabled = true;
    markDisabled();
    this.chips.hidden = true;
    this.input.disabled = true;
    this.send.disabled = true;
    this.bubble('note', message || S.notAvailable);
    this.announce(message || S.notAvailable);
    if (!this.root.hidden) this.closeBtn.focus(); // keep focus (and Esc) inside the dialog
  }

  private async post(body: unknown): Promise<{ ok?: boolean; reply?: string; code?: string; message?: string }> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
    try {
      return (await res.json()) as { ok?: boolean; reply?: string; code?: string; message?: string };
    } catch {
      return { ok: false, code: 'error' };
    }
  }

  private async ping(): Promise<void> {
    this.checked = true;
    try {
      const r = await this.post({ ping: true });
      if (r.code === 'disabled') this.turnOff(r.message ?? S.notAvailable);
    } catch {
      this.checked = false; // offline: try again next time
    }
  }

  private async submit(raw: string): Promise<void> {
    const text = raw.trim().slice(0, MAX_USER);
    if (!text || this.busy || this.disabled) return;
    this.input.value = '';
    this.input.style.height = 'auto';
    this.chips.hidden = true;
    this.bubble('user', text);
    this.history = trimmed([...this.history, { role: 'user', content: text }]);
    this.setBusy(true);

    const typing = el('div', 'osf-chat__typing');
    typing.setAttribute('role', 'status');
    typing.setAttribute('aria-label', S.typing);
    typing.append(el('span'), el('span'), el('span'));
    this.log.append(typing);
    this.scroll();

    try {
      const r = await this.post({ messages: this.history, page: location.pathname.slice(0, 200) });
      typing.remove();
      if (r.ok && typeof r.reply === 'string' && r.reply) {
        this.history.push({ role: 'assistant', content: r.reply.slice(0, MAX_ASSISTANT) });
        save(this.history);
        this.bubble('assistant', r.reply);
        this.announce(r.reply);
      } else if (r.code === 'disabled') {
        this.history.pop();
        this.turnOff(r.message ?? S.notAvailable);
      } else {
        this.history.pop(); // keep user/assistant alternation for the next try
        const msg = r.message || S.offline;
        this.bubble('note', msg);
        this.announce(msg);
      }
    } catch {
      typing.remove();
      this.history.pop();
      this.bubble('note', S.offline);
      this.announce(S.offline);
    } finally {
      this.setBusy(false);
      if (!this.disabled) this.input.focus();
    }
  }
}
