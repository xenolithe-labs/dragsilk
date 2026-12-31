// The names an installation of this code used before the product was renamed, and the refusals that keep them from being half-read.
// No alias is read (no backwards compatibility before 1.0.0): an old variable that is set, an old settings file, an old default data home or an
// old password file with no new one is ONE plain line naming the new name, never a silent ignore (an ignored old data home variable would run
// as the default data home, the fault the data-home slices closed).
// The old names are not in the code: they are read from `renamed.json` in the code folder's root, which only installations that had the old
// names carry. A tree without the file (a fresh public checkout, whose users never had other names) refuses nothing. The file is read from the
// code folder only (never the data home or the current folder), parsed strictly, and a damaged file stops every start.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const RENAMED_FILE = 'renamed.json';

const Word = z.string().regex(/^[A-Za-z0-9._-]{1,60}$/);
export const RenamedSchema = z.strictObject({
  format: z.literal(1),
  /** The old prefix of the environment variables, with its underscore (the new one is `DRAGSILK_`). */
  variable_prefix: z.string().regex(/^[A-Z][A-Z0-9]{1,30}_$/),
  /** The old name of the settings file in a data home. */
  settings_file: Word,
  /** The old default data home folder under the user's home folder. */
  home_folder: Word,
  /** The old password files in a data home's `.secrets/`, each with its new name. */
  secret_files: z.array(z.strictObject({ old: Word, new: Word })).max(10),
  /** Container and compose-project name prefixes an existing adoption record may still carry (a container keeps its name; a volume cannot be renamed). */
  container_prefixes: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}-$/)).max(10),
  project_names: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/)).max(10),
  /** Live database containers of this installation under their old names: the test set-up checks it never restarted one. */
  containers: z.array(z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,62}$/)).max(10),
});
export type Renamed = z.infer<typeof RenamedSchema>;

const codeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Parse the text of a `renamed.json`; throws one line naming the file when it is not valid. */
export function parseRenamed(text: string, file: string): Renamed {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON: fix it or remove it (it lists the names this installation used before the rename).`);
  }
  const p = RenamedSchema.safeParse(raw);
  if (!p.success) throw new Error(`${file} is not a valid list of old names (${p.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; ')}): fix it or remove it.`);
  return p.data;
}

let cached: { value: Renamed | null } | null = null;
/** The old names of this installation (`<code folder>/renamed.json`), or null when the file is not there. Read once. */
export function renamed(root: string = codeRoot): Renamed | null {
  if (root === codeRoot && cached) return cached.value;
  const file = join(root, RENAMED_FILE);
  const value = existsSync(file) ? parseRenamed(readFileSync(file, 'utf8'), file) : null;
  if (root === codeRoot) cached = { value };
  return value;
}

/** An old variable that is set: one line naming the new one (and how many more), or null. */
export function oldVariableProblem(raw: NodeJS.ProcessEnv, r: Renamed | null): string | null {
  if (!r) return null;
  const old = Object.keys(raw).filter((k) => k.startsWith(r.variable_prefix) && raw[k] !== undefined).sort();
  if (old.length === 0) return null;
  const k = old[0]!;
  return `${k} is no longer read: the product was renamed. Use DRAGSILK_${k.slice(r.variable_prefix.length)} instead${old.length > 1 ? ` (also: ${old.slice(1).join(', ')})` : ''}. Change it where it is set (a shell profile, a wrapper, a launcher).`;
}

/** The data home still holds the old settings file and no new one: one line saying to move it. */
export function oldSettingsProblem(homeDir: string, settingsPath: string, explicit: boolean, r: Renamed | null): string | null {
  if (!r || explicit) return null;
  const old = join(homeDir, r.settings_file);
  return !existsSync(settingsPath) && existsSync(old) ? `${old} was renamed: move it to ${settingsPath} (same content).` : null;
}

/** The default data home is asked for and only the old one exists: one line saying to move it (or to name it). */
export function oldHomeProblem(homeDir: string, defaulted: boolean, userHome: string, r: Renamed | null): string | null {
  if (!r || !defaulted || existsSync(homeDir)) return null;
  const old = join(userHome, r.home_folder);
  return existsSync(old) ? `the data home ${homeDir} does not exist, but ${old} does: the product was renamed. Move the folder (same content), or name it with DRAGSILK_HOME.` : null;
}

/**
 * A password file under its old name and none under the new one: one line saying to move it. Checked before a database start makes new
 * passwords (new passwords do not open the existing volume).
 */
export function oldSecretsProblem(secretsDir: string, r: Renamed | null): string | null {
  if (!r) return null;
  for (const s of r.secret_files) {
    if (existsSync(join(secretsDir, s.old)) && !existsSync(join(secretsDir, s.new))) return `${join(secretsDir, s.old)} was renamed: move it to ${join(secretsDir, s.new)} (never open it; same file). Nothing was touched.`;
  }
  return null;
}

/** The container names an adoption record may carry: the new prefix, and the old prefixes of this installation. */
export const recordContainerOk = (name: string, r: Renamed | null): boolean =>
  ['dragsilk-', ...(r?.container_prefixes ?? [])].some((p) => name.startsWith(p) && /^[a-z0-9-]+$/.test(name.slice(p.length)) && name.length > p.length);
/**
 * The compose project names an adoption record may carry: `dragsilk` or `dragsilk-<words>`, this installation's old ones, and `<old prefix><words>`
 * (the old code made projects `<old name>` or `<old name>-<words>`: a rehearsal or a second old installation used the second form).
 */
export const recordProjectOk = (name: string, r: Renamed | null): boolean =>
  /^dragsilk(-[a-z0-9]+)*$/.test(name) || (r?.project_names ?? []).includes(name) || (r?.container_prefixes ?? []).some((p) => name.startsWith(p) && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name.slice(p.length)));
