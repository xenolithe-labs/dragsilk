// D4: one "more" control for every text the page cuts short (research summaries on every list, the title of a work row, the comment in the
// "Also about" dialog). A text is cut by length (MoreText) or by the box (useTruncated, for a row that clamps with an ellipsis); the control
// is a real button that says what it opens, and it is shown only when something is hidden.
import { useLayoutEffect, useState, type RefObject } from 'react';

/** True while the text in the element is cut by its box (an ellipsis or a line clamp). Re-measured when the element is resized. */
export function useTruncated(ref: RefObject<HTMLElement | null>, whole: boolean, dep?: unknown): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!whole) setCut(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, whole, dep]);
  return cut || whole;
}

/** The text, cut at `max` characters on a word, with "more" / "less" after it. `what` names the text for a screen reader. */
export function MoreText({ text, max, what, className }: { text: string; max: number; what: string; className?: string }) {
  const [more, setMore] = useState(false);
  const long = text.length > max;
  let shown = text;
  if (long && !more) {
    const c = text.slice(0, max - 1);
    const at = c.lastIndexOf(' ');
    shown = `${(at > max * 0.5 ? c.slice(0, at) : c).trimEnd()}…`;
  }
  return (
    <span className={className}>
      {shown}
      {long && (
        <>
          {' '}
          <button type="button" className="lnk more-t" aria-expanded={more} onClick={() => setMore((m) => !m)}>
            {more ? 'less' : 'more'}
            <span className="sr"> of {what}</span>
          </button>
        </>
      )}
    </span>
  );
}
