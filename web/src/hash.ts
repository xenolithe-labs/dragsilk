// The view and the opened record live in the URL hash: #/<view>/<id>?key=value
import { useEffect, useState } from 'react';

export const VIEWS = ['roadmap', 'initiatives', 'history', 'work', 'bugs', 'decisions', 'evidence', 'archive', 'comments', 'features', 'research'] as const;
export type View = (typeof VIEWS)[number];

export interface Route {
  view: View;
  id: string;
  q: Record<string, string>;
  /** A page of its own: an item (`#/item/I-012`) or a release (`#/release/0.7.0`). Its `view` is the tab it belongs to. */
  page?: 'item' | 'release' | 'initiative' | PhonePage;
}

/** Pages of the phone layout (also reachable on a laptop): More, My changes, Jump to a record, This phone. */
export type PhonePage = 'more' | 'changes' | 'jump' | 'phone';
export const PHONE_PAGES: readonly string[] = ['more', 'changes', 'jump', 'phone'];

/** The singular forms of the stable links open the plural view with the record: `#/bug/<id>`, `#/decision/<id>`. */
const ALIAS: Record<string, View> = { bug: 'bugs', decision: 'decisions', work: 'work', evidence: 'evidence', feature: 'features' };

export function parseHash(h: string): Route {
  const s = h.replace(/^#\/?/, '');
  const [path = '', query = ''] = s.split('?');
  const [v = '', ...rest] = path.split('/');
  const page = v === 'item' || v === 'release' || v === 'initiative' || PHONE_PAGES.includes(v) ? (v as 'item' | 'release' | 'initiative' | PhonePage) : undefined;
  const view = page ? (page === 'release' ? 'archive' : page === 'initiative' ? 'initiatives' : 'roadmap') : (VIEWS as readonly string[]).includes(v) ? (v as View) : (ALIAS[v] ?? 'roadmap');
  let id = '';
  try {
    id = decodeURIComponent(rest.join('/'));
  } catch {
    id = '';
  }
  const q: Record<string, string> = {};
  for (const [k, val] of new URLSearchParams(query)) q[k] = val;
  return { view, id, q, ...(page ? { page } : {}) };
}

export function hashOf(view: View, id = '', q: Record<string, string> = {}): string {
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '')).toString();
  return `#/${view}${id ? `/${encodeURIComponent(id)}` : ''}${qs ? `?${qs}` : ''}`;
}

/** A registry feature id: `domain.name`, lower case with dots and dashes. */
export const FEATURE_ID = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;

/** The stable address of a record, as `link(id)` answers it (`#/item/I-012`); `q` adds a state of the page (a picture opened large). */
export function stableHash(id: string, q: Record<string, string> = {}): string {
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '')).toString();
  const tail = qs ? `?${qs}` : '';
  if (/^I-\d{3,}$/.test(id)) return `#/item/${id}${tail}`;
  if (/^P-\d{3,}$/.test(id)) return `#/initiative/${id}${tail}`;
  if (/^BUG-/.test(id)) return `#/bug/${encodeURIComponent(id)}${tail}`;
  if (/^W\d+\/[a-z0-9]+$/i.test(id)) return `#/decision/${id.split('/')[0]}${tail}`;
  if (/^W\d+$/.test(id)) return `#/decision/${id}${tail}`;
  if (/^E-\d{4,}$/.test(id)) return `#/evidence/${id}${tail}`;
  if (/^R-\d{3,}$/.test(id)) return `#/research/${id}${tail}`;
  if (/^\d+\.\d+\.\d+$|^backlog$|^later$|^after-|^[a-z0-9][a-z0-9-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) return `#/release/${encodeURIComponent(id)}${tail}`;
  if (FEATURE_ID.test(id) && !/^\d+(\.\d+)+$/.test(id)) return `#/features/${encodeURIComponent(id)}${tail}`;
  return `#/work/${encodeURIComponent(id)}${tail}`;
}

/** The hash of `route` with some of its query keys set (a value of '' removes the key): the same page in another state. */
export function withQuery(route: Route, patch: Record<string, string>): string {
  const q = { ...route.q, ...patch };
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '')).toString();
  const head = route.page ? `#/${route.page}/${encodeURIComponent(route.id)}` : hashOf(route.view, route.id).replace(/\?.*$/, '');
  return `${head}${qs ? `?${qs}` : ''}`;
}

/** The full address a person can paste elsewhere. */
export const fullLink = (hash: string): string => `${location.origin}${location.pathname}${hash}`;

export const go = (view: View, id = '', q: Record<string, string> = {}): void => {
  location.hash = hashOf(view, id, q);
};

/** Replace the current entry (used for filters, so Back does not step through every keystroke). */
export const goReplace = (view: View, id = '', q: Record<string, string> = {}): void => {
  history.replaceState(null, '', hashOf(view, id, q));
  window.dispatchEvent(new HashChangeEvent('hashchange'));
};

export function useRoute(): Route {
  const [r, setR] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setR(parseHash(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return r;
}

/** Which view a record id belongs to, for links inside text. */
export function linkFor(id: string, workIds: Set<string>): string | null {
  if (/^W\d+$/.test(id)) return hashOf('decisions', id);
  if (/^BUG-/.test(id)) return hashOf('bugs', id);
  if (/^I-\d{3,}$/.test(id) || /^P-\d{3,}$/.test(id)) return stableHash(id);
  if (/^E-\d{4,}$/.test(id)) return hashOf('evidence', id);
  if (workIds.has(id)) return hashOf('work', id);
  return null;
}

/** Back goes where the person came from; with no earlier page of this app it goes to `fallback`. */
let appNavs = 0;
if (typeof window !== 'undefined') window.addEventListener('hashchange', (e) => e.isTrusted && void appNavs++);
export function goBack(fallback: string): void {
  if (appNavs > 0) history.back();
  else location.hash = fallback;
}

/**
 * Back to a record after a save on a page of its own (an edit, a comment): the page before is the record when the person came from it,
 * and when it is not (a link opened the edit page directly, or the history says something else) the record's own address is used.
 */
export function goBackTo(target: string): void {
  const same = (a: string, b: string): boolean => {
    const x = parseHash(a);
    const y = parseHash(b);
    return x.view === y.view && x.id === y.id && x.page === y.page && !x.q['edit'] && !x.q['comment'] && !x.q['large'];
  };
  if (appNavs > 0) {
    history.back();
    window.setTimeout(() => {
      if (!same(location.hash, target)) location.replace(target);
    }, 250);
  } else location.replace(target);
}
