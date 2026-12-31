// Small pieces of the Round 3 pages: a status with its glyph and word, a severity, and the dialog shell (focus trap, Escape,
// the scrim). Class names follow the design prototype.
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { STATE_WORD, STATUS_WORD } from './r3.ts';

export const St = ({ k, label }: { k: string; label?: string }) => (
  <span className={`st st-${k}`}>
    <i className={`g g-${k}`} aria-hidden="true" />
    <span>{label ?? STATUS_WORD[k] ?? STATE_WORD[k] ?? k}</span>
  </span>
);

const SEV: Record<string, string> = { blocker: 'Blocker', major: 'Major', minor: 'Minor', unknown: 'Unknown' };
export const Sev = ({ k }: { k: string }) => (
  <span className={`sev sev-${k}`}>
    <i className={`sg sg-${k}`} aria-hidden="true" />
    {SEV[k] ?? k}
  </span>
);

interface DlgProps {
  title: ReactNode;
  children: ReactNode;
  footer: ReactNode;
  cls?: string;
  onClose: () => void;
  /** A selector inside the dialog that takes focus first (else the checked radio, the first field, then the first button). */
  focus?: string;
}

const TABBABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]';

export function Dlg({ title, children, footer, cls = '', onClose, focus }: DlgProps) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  // WCAG 2.4.3 (G10): when the dialog closes, focus goes back to the control that opened it, unless the caller has already put it somewhere
  // else (then focus is not on the page body) or the opener is gone.
  const opener = useRef<Element | null>(typeof document !== 'undefined' ? document.activeElement : null);
  useEffect(
    () => () => {
      const o = opener.current as HTMLElement | null;
      window.setTimeout(() => {
        const a = document.activeElement;
        if (o && o.isConnected && o !== document.body && (!a || a === document.body)) o.focus({ preventScroll: true });
      }, 0);
    },
    [],
  );
  useEffect(() => {
    if (!first.current) return;
    first.current = false;
    const root = ref.current;
    if (!root) return;
    const el = (focus && root.querySelector<HTMLElement>(focus)) || root.querySelector<HTMLElement>('input:checked, input:not([type=checkbox]):not([type=radio]):not([disabled]), select, textarea, .dlg-b button:not([disabled])') || root.querySelector<HTMLElement>('.dlg-f button');
    el?.focus();
  }, [focus]);
  // WebKit does not focus a checkbox or radio on a click: focus falls to the page, outside the dialog, so the keydown below never sees
  // Esc (walk F7). The dialog takes focus back when a click leaves it on the page, and Esc on the page closes it as well.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as Node | null;
      if (ref.current && t && ref.current.contains(t)) return; // the dialog's own handler took it
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const f = [...(ref.current?.querySelectorAll<HTMLElement>(TABBABLE) ?? [])].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const k = f.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && k <= 0) {
      e.preventDefault();
      f[f.length - 1]!.focus();
    } else if (!e.shiftKey && k === f.length - 1) {
      e.preventDefault();
      f[0]!.focus();
    }
  };
  return (
    <div className="r3">
      <div
        className="scrim"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className={`dlg ${cls}`} role="dialog" aria-modal="true" aria-labelledby={`${id}t`} ref={ref} tabIndex={-1} onKeyDown={key} onClick={() => window.setTimeout(() => { if (ref.current && (document.activeElement === document.body || !document.activeElement)) ref.current.focus({ preventScroll: true }); }, 0)}>
          <div className="dlg-h">
            <h2 id={`${id}t`}>{title}</h2>
            <button type="button" className="btn quiet small ib" aria-label="Close" onClick={onClose}>
              &#215;
            </button>
          </div>
          <div className="dlg-b">{children}</div>
          <div className="dlg-f">{footer}</div>
        </div>
      </div>
    </div>
  );
}
