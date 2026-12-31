// Small helpers the views share. The document itself must never scroll: only a view's own scroll container.

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
    if (p.classList.contains('wrap')) return null;
  }
  return null;
}

/** Scroll `el` into view inside its own scroll container (all of them, nearest first), never the document. */
export function scrollWithin(el: HTMLElement | null, block: 'start' | 'center' = 'start', inset = 12): void {
  if (!el) return;
  let node: HTMLElement | null = el;
  for (let guard = 0; guard < 6 && node; guard++) {
    const sp = scrollParent(node);
    if (!sp) break;
    const a = el.getBoundingClientRect();
    const b = sp.getBoundingClientRect();
    const delta = block === 'center' ? a.top - b.top - (b.height - a.height) / 2 : a.top - b.top - inset;
    sp.scrollTop += delta;
    node = sp;
  }
  resetDocumentScroll();
}

export function resetDocumentScroll(): void {
  for (const e of [document.scrollingElement, document.documentElement, document.body, document.querySelector('.wrap'), document.querySelector('.app')]) {
    if (e && (e.scrollTop !== 0 || e.scrollLeft !== 0)) {
      e.scrollTop = 0;
      e.scrollLeft = 0;
    }
  }
}

/** Focus without letting the browser scroll anything; then bring the element into its own container. */
export function focusEl(el: HTMLElement | null, scroll = true): void {
  if (!el) return;
  el.focus({ preventScroll: true });
  if (scroll) scrollWithin(el, 'center');
}

/** Move focus to the heading of the current view (the target of "Skip to the view"). */
export function focusHeading(): void {
  // A heading you can see: the opened record's, else the view's own (never the screen-reader-only one when another exists).
  const all = [...document.querySelectorAll<HTMLElement>('main h1')];
  const h = all.find((e) => e.offsetParent !== null && !e.classList.contains('sr')) ?? all[0];
  if (!h) return;
  h.tabIndex = -1;
  h.focus({ preventScroll: true });
}

/** Focus lost to the page body (a button went away): put it on a visible heading. */
export function keepFocus(): void {
  const a = document.activeElement;
  if (!a || a === document.body || !document.body.contains(a) || (a as HTMLElement).offsetParent === null) focusHeading();
}

const pad = (n: number) => String(n).padStart(2, '0');
/** One time format on the whole page: local time, "2026-12-24 20:42". Accepts an ISO string or an already local stamp. */
export function fmtLocal(s: string): string {
  if (!s) return '';
  if (/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Really on screen: not inside a closed <details> (which keeps a layout box in Chromium) and not display:none. */
export function isShown(el: HTMLElement | null): boolean {
  if (!el || el.offsetParent === null) return false;
  for (let p = el.parentElement; p; p = p.parentElement) if (p instanceof HTMLDetailsElement && !p.open) return false;
  return true;
}

/**
 * Copy text. A page opened over plain http on the home network has no clipboard API (it needs a secure context), so there the text is put
 * in a field that is out of sight, selected, and copied with the browser's own copy command.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the selection copy */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;font-size:16px';
  const was = document.activeElement as HTMLElement | null;
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  was?.focus?.({ preventScroll: true });
  return ok;
}
