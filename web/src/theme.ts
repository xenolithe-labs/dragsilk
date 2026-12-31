// The page's theme (system, light, dark): one value for the whole page, remembered in localStorage when the page may touch it.
import { useSyncExternalStore } from 'react';

export type Theme = 'system' | 'light' | 'dark';
const THEME_KEY = 'dragsilk-theme';

function readTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system'; // a sandboxed page may not touch localStorage
  }
}
function applyTheme(t: Theme): void {
  const el = document.documentElement;
  if (t === 'system') el.removeAttribute('data-theme');
  else el.setAttribute('data-theme', t);
}

let current: Theme = typeof document === 'undefined' ? 'system' : readTheme();
const listeners = new Set<() => void>();
if (typeof document !== 'undefined') applyTheme(current);

export function cycleTheme(): void {
  current = current === 'system' ? 'light' : current === 'light' ? 'dark' : 'system';
  applyTheme(current);
  try {
    localStorage.setItem(THEME_KEY, current);
  } catch {
    /* not remembered in a sandboxed page */
  }
  listeners.forEach((l) => l());
}

export const themeWord = (t: Theme): string => (t === 'system' ? 'System' : t === 'light' ? 'Light' : 'Dark');

export function useTheme(): Theme {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => 'system',
  );
}
