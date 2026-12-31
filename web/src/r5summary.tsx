// Round 5: the Summary field every create form shares. A visible label, one help line, a counter (240), line breaks turned into spaces
// (typed, dropped or pasted), and its own place for a refusal: the message is under THIS field and the field points at it with
// aria-describedby, so a person who filled in the name is never told about the summary under the name.
import { useId, type ClipboardEvent } from 'react';
import { SUMMARY_MAX, oneLine } from './r5text.ts';

export function SummaryField({
  id,
  value,
  onChange,
  error,
  help = 'One line: what this is, more than the title',
  autoFocus,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  /** The refusal to show under this field ('' = none). */
  error: string;
  help?: string;
  autoFocus?: boolean;
}) {
  const uid = useId();
  const helpId = `${uid}h`;
  const errId = `${uid}e`;
  const n = value.length;
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!/[\r\n\u2028\u2029]/.test(text)) return; // a plain paste is the browser's own
    e.preventDefault();
    const el = e.currentTarget;
    const from = el.selectionStart ?? value.length;
    const to = el.selectionEnd ?? value.length;
    const next = (value.slice(0, from) + oneLine(text.trim()) + value.slice(to)).slice(0, SUMMARY_MAX);
    onChange(next);
    const at = Math.min(next.length, from + oneLine(text.trim()).length);
    requestAnimationFrame(() => el.setSelectionRange(at, at));
  };
  return (
    <div className="fld sumf">
      <label className="lab" htmlFor={id}>
        Summary
      </label>
      <input
        id={id}
        className="field"
        value={value}
        maxLength={SUMMARY_MAX}
        autoComplete="off"
        autoFocus={autoFocus}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? `${helpId} ${errId}` : helpId}
        onChange={(e) => onChange(oneLine(e.target.value))}
        onPaste={paste}
      />
      <p className="hint sumf-help">
        <span id={helpId}>{help}</span>
        <span className={`sumf-n${n >= SUMMARY_MAX - 20 ? ' near' : ''}`}>
          {n}/{SUMMARY_MAX}
        </span>
      </p>
      {error ? (
        <p className="err" id={errId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
