// Round 4 walk F13: search matches by word prefix and ignores punctuation, so "studioview css uses shadow" finds
// "StudioView.css uses --shadow-md, which is not a token". Every word typed must start some word of the record's text.
const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function matchWords(query: string, ...texts: (string | null | undefined)[]): boolean {
  const want = words(query);
  if (!want.length) return true;
  const have = words(texts.filter(Boolean).join(' '));
  return want.every((w) => have.some((h) => h.startsWith(w)));
}

/* ───────────────────────── G2: Jump and the phone Find reach archived records and features ───────────────────────── */
import { useEffect, useState } from 'react';
import findQ from '../../graphql/queries/find.graphql?raw';
import { gql } from './graph.ts';
import { readOnly } from './api.ts';

export interface FoundRecord {
  id: string;
  kind: string;
  title: string;
  status: string | null;
  archived: boolean;
}

/** What the server finds for the words typed (every status of a record, archived ones marked, and feature ids), a moment after typing stops. */
export function useFound(q: string): { rows: FoundRecord[]; settled: boolean } {
  const [found, setFound] = useState<{ q: string; rows: FoundRecord[] }>({ q: '', rows: [] });
  const t = q.trim();
  useEffect(() => {
    if (!t || readOnly) return;
    let dead = false;
    const timer = window.setTimeout(() => {
      gql<{ findRecords: FoundRecord[] }>(findQ, { q: t, limit: 30 }).then(
        (d) => !dead && setFound({ q: t, rows: d.findRecords }),
        () => undefined,
      );
    }, 200);
    return () => {
      dead = true;
      window.clearTimeout(timer);
    };
  }, [t]);
  return found.q === t ? { rows: found.rows, settled: true } : { rows: [], settled: readOnly || !t };
}

export const KIND_WORD: Record<string, string> = { initiative: 'Initiative', release: 'Release', item: 'Item', bug: 'Bug', work: 'Work', decision: 'Decision', research: 'Research', feature: 'Feature' };

/** Where else to look when nothing matches. */
export const NOTHING_ELSE = 'Jump looks at every record, archived ones too, and at feature ids. Comments are found on the Comments page, and documents under a feature.';
