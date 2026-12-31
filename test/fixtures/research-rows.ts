// Made-up research notes for the Research page tests and pictures (no real records).
const SUBJECTS = [
  { id: 'demo.forest', kind: 'feature', title: 'Forest view of the demo graph' },
  { id: 'I-901', kind: 'item', title: 'Make the lake view faster' },
  { id: 'demo-lake-work', kind: 'work', title: 'Lake renderer spike' },
  { id: 'BUG-20260101-moss-clips', kind: 'bug', title: 'Moss label clips at the edge' },
  { id: 'W901', kind: 'decision', title: 'Which river layout do we ship' },
  { id: 'P-901', kind: 'initiative', title: 'Make the demo landscape fast' },
];
const loc = (kind: string, o: Record<string, unknown> = {}) => ({ kind, repo: null, path: null, url: null, vault: null, vaultPath: null, text: '', gone: false, ...o });
export const BASE_ROWS: Record<string, unknown>[] = [
  { id: 'R-901', title: 'Forest layouts compared', summary: 'Compares three forest layouts for the demo graph and measures how long each takes to settle on ten thousand nodes.', date: '2026-12-20', state: 'current', origin: 'person', addedBy: 'builder-1', supersededBy: null, location: loc('repo', { repo: 'demo-app', path: 'docs/research/forest-layouts', text: 'demo-app: docs/research/forest-layouts' }), about: [{ ...SUBJECTS[0], state: 'linked', source: 'person', by: 'builder-1' }, { ...SUBJECTS[5], state: 'linked', source: 'person', by: null }] },
  { id: 'R-902', title: 'Lake renderer options', summary: 'Canvas against WebGL for the lake view, with frame times at 1,000 and 50,000 edges.', date: '2026-12-18', state: 'current', origin: 'person', addedBy: 'builder-2', supersededBy: null, location: loc('repo', { repo: 'demo-app', path: 'docs/research/lake-renderer', text: 'demo-app: docs/research/lake-renderer' }), about: [{ ...SUBJECTS[1], state: 'linked', source: 'person', by: null }, { ...SUBJECTS[2], state: 'linked', source: 'text', by: null }] },
  { id: 'R-903', title: 'Label clipping at the edge of a view', summary: 'Why moss labels are cut off at the edge, and three ways to keep them whole.', date: '2026-12-10', state: 'current', origin: 'import', addedBy: 'import', supersededBy: null, location: loc('repo', { repo: 'demo-app', path: 'docs/research/label-clipping', text: 'demo-app: docs/research/label-clipping' }), about: [{ ...SUBJECTS[3], state: 'linked', source: 'import', by: null }] },
  { id: 'R-904', title: 'River layout survey (web)', summary: 'A survey article on river layouts for network pictures.', date: '2026-11-30', state: 'current', origin: 'person', addedBy: 'owner', supersededBy: null, location: loc('web', { url: 'https://example.com/river-layouts', text: 'example.com/river-layouts' }), about: [{ ...SUBJECTS[4], state: 'linked', source: 'person', by: 'owner' }] },
  { id: 'R-905', title: 'River layout notes in the vault', summary: 'My own notes from reading the river layout survey.', date: '2026-11-29', state: 'current', origin: 'person', addedBy: 'owner', supersededBy: null, location: loc('vault', { vault: 'notes', vaultPath: 'demo/river-notes.md', text: 'notes: demo/river-notes.md' }), about: [{ ...SUBJECTS[4], state: 'suggested', source: 'text', by: null }] },
  { id: 'R-906', title: 'Early forest sketch', summary: 'The first sketch of a forest view, replaced by the comparison.', date: '2026-10-02', state: 'superseded', origin: 'person', addedBy: 'builder-1', supersededBy: 'R-901', location: loc('repo', { repo: 'other-app', path: 'notes/forest-sketch', text: 'other-app: notes/forest-sketch' }), about: [{ ...SUBJECTS[0], state: 'linked', source: 'person', by: null }] },
  { id: 'R-907', title: 'A note about nothing yet', summary: 'Written before anything existed to be about.', date: '2026-09-01', state: 'current', origin: 'person', addedBy: 'owner', supersededBy: null, location: loc('vault', { vault: 'notes', vaultPath: 'loose.md', text: 'notes: loose.md' }), about: [] },
];
/** n made-up rows for the speed test. */
export function manyRows(n: number): Record<string, unknown>[] {
  const words = ['forest', 'lake', 'river', 'moss', 'canvas', 'layout', 'frame', 'label', 'graph', 'settle', 'render', 'clip'];
  return Array.from({ length: n }, (_, i) => {
    const w = (k: number): string => words[(i * 7 + k * 3) % words.length] ?? "";
    return { ...BASE_ROWS[i % BASE_ROWS.length], id: `R-${String(1000 + i).padStart(4, '0')}`, title: `${w(0)} ${w(1)} study number ${i}`, summary: `How the ${w(2)} and the ${w(3)} behave when the ${w(4)} is large. ${'Some more words about it. '.repeat(3)}`, date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}` };
  });
}
