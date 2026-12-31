// Judging a bug on a phone: the docked bar (severity buttons, one reason box, why Save is off, Save and next), the page for a
// comment, and the end of the list (the phone design).
import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import type { BugRow, Severity } from '../../../src/lib/types.ts';
import { effSev, idLabel, isLowering, SEV_WORD } from '../derive.ts';
import { goBackTo, hashOf, useRoute } from '../hash.ts';
import { Dock, NO_REACH, useDraft, useRetryWith, useWritable } from '../phone.tsx';
import { useStore } from '../store.tsx';
import { SevChip } from '../ui.tsx';

const SEVS: Severity[] = ['blocker', 'major', 'minor'];

/** A text area that grows with what is typed, up to three lines; Return closes the keyboard and does not send. */
export function GrowBox({ id, value, onChange, placeholder, label, maxLines = 3, disabled }: { id: string; value: string; onChange: (v: string) => void; placeholder: string; label: string; maxLines?: number; disabled?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight + 2, 22 * maxLines + 22)}px`;
  }, [value, maxLines]);
  return (
    <>
      <label className="sr" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        ref={ref}
        className="field pgrow"
        rows={1}
        enterKeyHint="done"
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        autoCapitalize="sentences"
        onChange={(e) => onChange(e.target.value.replace(/\n/g, ' '))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur(); // Return closes the keyboard; it never saves
          }
        }}
      />
    </>
  );
}

const short = (t: string, n = 46): string => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);

export function PhoneJudge({ bug, onSaved, lastReason, setLastReason, q }: { bug: BugRow; onSaved: (savedId: string) => void; lastReason: string; setLastReason: (r: string) => void; q: Record<string, string> }) {
  const { edit, busy, setStatus } = useStore();
  const { blocked } = useWritable();
  const [sev, setSev] = useState<Severity | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    setSev(null);
    setReason('');
  }, [bug.id]);
  const lowering = !!sev && isLowering(effSev(bug), sev);
  const need = lowering && !reason.trim();
  const off = !sev || need || busy > 0 || blocked;
  const why = blocked ? NO_REACH : !sev ? 'Choose a severity first' : need ? 'Say why you lower it' : `${SEV_WORD[sev]} chosen. Nothing is saved yet.`;
  const save = async () => {
    if (!sev || off) return;
    const r = await edit({ action: 'bug.severity', id: bug.id, severity: sev, reason: reason.trim() });
    if (!r) return; // "Not saved": the band says so, and what was typed stays
    if (reason.trim()) setLastReason(reason.trim());
    (document.activeElement as HTMLElement | null)?.blur();
    setStatus({ lead: SEV_WORD[sev]!, text: `saved on “${short(bug.title)}”. Next bug shown.`, ...(r.change.n > 0 ? { undo: { n: r.change.n, back: hashOf('bugs', bug.id, q) } } : {}) });
    onSaved(bug.id);
  };
  useRetryWith(save);
  return (
    <form
      className="dbar pj"
      aria-label="Judge this bug"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="pj-sev" role="radiogroup" aria-label="Severity">
        {SEVS.map((v) => (
          <label key={v} className={`pj-b${sev === v ? ' on' : ''}`}>
            <input type="radio" name="psev" checked={sev === v} disabled={blocked} onChange={() => setSev(v)} />
            <SevChip sev={v} />
          </label>
        ))}
      </div>
      <GrowBox id="preason" label={lowering ? 'Why is it lower?' : 'Reason'} placeholder={lowering ? 'Why is it lower? (needed)' : 'Reason (optional)'} value={reason} onChange={setReason} disabled={blocked} />
      {lastReason && sev && !reason.trim() && (
        <button className="btn same-last" type="button" onClick={() => setReason(lastReason)} disabled={blocked}>
          Same as last: {short(lastReason, 60)}
        </button>
      )}
      <div className="pj-go">
        <span className="why" role="status">
          {why}
        </span>
        <button className="btn primary" type="submit" disabled={off}>
          Save and next
        </button>
      </div>
    </form>
  );
}

/** The comment page: Back cancels, Send is docked, the text is kept when the person comes back. */
export function PhoneComment({ bug, hostLabel }: { bug: { id: string; title: string }; hostLabel?: string }) {
  const { edit, busy } = useStore();
  const { blocked } = useWritable();
  const route = useRoute();
  const [text, setText, clear] = useDraft(`comment:${bug.id}`);
  const send = async () => {
    if (!text.trim() || blocked) return;
    const r = await edit({ action: 'comment', id: bug.id, text: text.trim() });
    if (r) {
      clear();
      goBackTo(hashOf('bugs', bug.id, { ...route.q, comment: '' }));
    }
  };
  useRetryWith(send);
  return (
    <div className="ppage pcomment">
      <p className="ph kick">{hostLabel ?? `Bug ${idLabel(bug)}`}</p>
      <h1 className="h1">{bug.title}</h1>
      <Dock reserve={false}>
        <form
          className="dbar"
          aria-label="Write a comment"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea id="pcomment" className="field pgrow" rows={3} placeholder="Your comment for your lead agent" aria-label="Comment" autoFocus value={text} onChange={(e) => setText(e.target.value)} disabled={blocked} />
          <div className="pj-go">
            <span className="why">{blocked ? NO_REACH : 'A comment does not set a severity.'}</span>
            <button className="btn primary" type="submit" disabled={!text.trim() || busy > 0 || blocked}>
              Send
            </button>
          </div>
        </form>
      </Dock>
    </div>
  );
}

/** The last bug of the list as filtered is judged. */
export function AllJudged({ n, release, others, back }: { n: number; release: string; others: number; back: () => void }) {
  return (
    <div className="ppage pad all-judged">
      <h1 className="h1 center">All judged</h1>
      <p className="center">
        All {n} bugs {release ? `that hold ${release} ` : 'in this list '}have a severity.{others > 0 ? ` ${others} more are only in other releases.` : ''}
      </p>
      <Dock>
        <div className="dbar">
          <button className="btn primary" type="button" onClick={back}>
            All judged. Back to the list
          </button>
        </div>
      </Dock>
    </div>
  );
}
