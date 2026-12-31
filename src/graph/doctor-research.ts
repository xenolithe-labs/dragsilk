// The doctor lists of the `research` source (SOURCES.md 6): research whose location is gone or not readable, whose README is not
// shown, whose front matter names ids that match nothing, or that is about nothing. Registered with the doctor like the other lists.
import { clean, shq } from '../git/safe.ts';
import { pathVerdict, readPolicy } from '../lib/read-gate.ts';
import { researchFolderOf } from '../registry/source.ts';
import { registerDoctorList } from './doctor.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : []);

registerDoctorList(async ({ app, tx }) => {
  const roots = Object.keys(app.config.vault_roots ?? {});
  const rows = await tx.all(
    `MATCH (r:Research) WHERE r.gone = true OR (r.vault IS NOT NULL AND NOT r.vault IN $roots)
     RETURN r.id AS id, r.title AS title, r.repo AS repo, r.path AS path, r.vault AS vault ORDER BY r.id`,
    { roots },
  );
  if (rows.length === 0) return null;
  const lines = rows.map((r) => ({
    id: str(r['id']),
    text: r['vault'] != null ? `${str(r['id'])} "${clean(r['title'], 80)}": the vault root "${str(r['vault'])}" is not in the settings (vault_roots)` : `${str(r['id'])} "${clean(r['title'], 80)}": research location gone, ${str(r['repo'])}:${str(r['path'])} is not at the reference`,
    command: r['vault'] != null ? null : `dragsilk research ${shq(r['id'])} --superseded-by <R-id> (or restore the folder)`,
  }));
  return { key: 'research-location-gone', title: 'Research whose location is gone', information: false, beforeRule: false, lines, total: lines.length };
});

// Research records stored before the read gate whose repository location is outside the research folder, or on the deny list: they stay,
// and their page reads "not readable" or "the name is on the deny list" (each its own reason). Information only: the stored location is not rewritten.
registerDoctorList(async ({ app, tx }) => {
  const rows = await tx.all(`MATCH (r:Research) WHERE r.repo IS NOT NULL AND r.path IS NOT NULL RETURN r.id AS id, r.title AS title, r.repo AS repo, r.path AS path ORDER BY r.id`);
  const lines = rows.flatMap((r) => {
    const folder = researchFolderOf(app, str(r['repo']));
    const v = pathVerdict(str(r['path']), readPolicy(folder, 0));
    if (v.ok) return [];
    const where = `${str(r['id'])} "${clean(r['title'], 80)}": ${clean(r['repo'], 40)}:${clean(r['path'], 120)}`;
    if (v.kind === 'denied') return [{ id: str(r['id']), text: `${where} is not shown: the name is on the deny list`, command: `dragsilk research ${shq(r['id'])} --superseded-by <R-id> (the deny list lives in src/lib/read-gate.ts)` }];
    return [{
      id: str(r['id']),
      text: folder === '' ? `${where} is not readable: ${clean(r['repo'], 40)} has no research folder (setting research_folder)` : `${where} is outside ${folder}/ and is not readable`,
      command: folder === '' ? null : `dragsilk research add --title <title> --location ${folder}/<topic> (then) dragsilk research ${shq(r['id'])} --superseded-by <new R-id>`,
    }];
  });
  if (lines.length === 0) return null;
  return { key: 'research-location-unreadable', title: 'Research whose repository location is not readable', information: true, beforeRule: false, lines: lines.slice(0, 200), total: lines.length };
});

// Research whose README is not shown (the import keeps the record with the topic name, and says why). Information; the path only, no text of the file.
registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (r:Research) WHERE r.notShown IS NOT NULL RETURN r.id AS id, r.path AS path, r.notShown AS why ORDER BY r.id`);
  if (rows.length === 0) return null;
  const lines = rows.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} (${clean(r['path'], 160)}): ${clean(r['why'], 80)}`, command: null }));
  return { key: 'research-not-shown', title: 'Research whose README is not shown', information: true, beforeRule: false, lines: lines.slice(0, 200), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (r:Research) WHERE size(coalesce(r.badAbout, [])) > 0 RETURN r.id AS id, r.path AS path, r.badAbout AS bad ORDER BY r.id`);
  if (rows.length === 0) return null;
  const lines = rows.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} (${str(r['path'])}) front matter names ${strs(r['bad']).map((b) => `"${clean(b, 80)}"`).join(', ')}: matches no feature, domain, initiative, bug or research folder`, command: null }));
  return { key: 'research-front-matter-ids', title: 'Research front matter ids that match nothing', information: false, beforeRule: false, lines, total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(
    `MATCH (r:Research) WHERE NOT EXISTS { MATCH (r)-[:ABOUT]->() } AND NOT EXISTS { MATCH (j:Judgement {kind: 'research-about', research: r.id, verdict: 'linked'}) }
     RETURN r.id AS id, r.title AS title ORDER BY r.id`,
  );
  const stale = await tx.all(`MATCH (r:Research)-[a:ABOUT {state: 'suggested'}]->() WHERE r.at < datetime() - duration('P30D') AND NOT EXISTS { MATCH (j:Judgement {kind: 'research-about', research: r.id}) } RETURN DISTINCT r.id AS id, r.title AS title ORDER BY r.id`);
  const lines = [
    ...rows.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} "${clean(r['title'], 80)}" is about nothing yet`, command: `dragsilk research ${shq(r['id'])} --also <id>` })),
    ...stale.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} "${clean(r['title'], 80)}" has links found by text that nobody has looked at for over 30 days`, command: `dragsilk research ${shq(r['id'])} --also <id> (confirms) or --remove <id> (dismisses)` })),
  ];
  if (lines.length === 0) return null;
  return { key: 'research-unattached', title: 'Research about nothing, or with suggested links nobody looked at', information: true, beforeRule: false, lines: lines.slice(0, 200), total: lines.length };
});
