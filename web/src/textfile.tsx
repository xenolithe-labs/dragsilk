import { useId, useMemo, useState } from 'react';
import { Md } from './ui.tsx';

/** A Markdown file is recognised by its name only (`.md` or `.markdown`, any case): no media type is stored, and the content is never sniffed. */
export const isMarkdownFile = (file: string): boolean => /\.(md|markdown)$/i.test(file);

/** Over this many characters the file is shown as source: rendering it would stall the page (measured in test/web-textfile.test.ts). */
export const RENDER_MAX = 200_000;

/** A leading `---` block, split off so it is not drawn as a heading (the line after it, if any, is the body). */
export function splitFrontMatter(text: string): { front: string | null; body: string } {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? { front: m[1]!, body: text.slice(m[0].length) } : { front: null, body: text };
}

/** The text of an attached file: Markdown rendered by default with a Rendered / Source switch, every other text as it is. */
export function TextFile({ file, text }: { file: string; text: string }) {
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');
  const name = useId();
  const parts = useMemo(() => splitFrontMatter(text), [text]);
  if (!isMarkdownFile(file)) return <pre className="rtext">{text}</pre>;
  const big = text.length > RENDER_MAX;
  const rendered = mode === 'rendered' && !big;
  return (
    <div className="tf">
      {big ? (
        <p className="muted tf-note" role="status">
          Shown as source: this Markdown file is over {Math.round(RENDER_MAX / 1000)} KB, too large to draw quickly.
        </p>
      ) : (
        <div className="tf-bar">
          <span className="seg" role="radiogroup" aria-label="Show the file as">
            {(['rendered', 'source'] as const).map((k) => (
              <label key={k} className={mode === k ? 'on' : ''}>
                <input type="radio" name={name} value={k} checked={mode === k} onChange={() => setMode(k)} />
                {k === 'rendered' ? 'Rendered' : 'Source'}
              </label>
            ))}
          </span>
        </div>
      )}
      {rendered ? (
        <>
          {parts.front !== null && (
            <details className="tf-fm">
              <summary>Front matter ({parts.front.split(/\r?\n/).length} lines)</summary>
              <pre className="rtext">{parts.front}</pre>
            </details>
          )}
          <Md text={parts.body} doc />
        </>
      ) : (
        <pre className="rtext">{text}</pre>
      )}
    </div>
  );
}
