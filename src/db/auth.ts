// The database password lives in one file, `neo4j/<password>`, mode 0600. It is read here and nowhere else; no message
// of this module ever carries its content.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Auth {
  user: string;
  password: string;
}

/** 32 random url-safe characters. */
export function newPassword(): string {
  // The image hands the password to `neo4j-admin dbms set-initial-password <password>`: one that starts with "-" is read as
  // an option and the container never starts (a 1 in 32 chance with base64url). So the first character is a letter or digit.
  for (;;) {
    const p = randomBytes(24).toString('base64url');
    if (/^[A-Za-z0-9]/.test(p)) return p;
  }
}

/** Make the password file when it is missing. Returns true when it was made now. Never returns or prints the content. */
export function ensureAuthFile(path: string): boolean {
  if (existsSync(path)) return false;
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeFileSync(path, `neo4j/${newPassword()}`, { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return true;
}

/** The name of the copy the container reads (see ensureContainerCopy). */
export const containerCopyPath = (path: string): string => `${path}.container`;

/**
 * The Neo4j image reads NEO4J_AUTH_FILE only when the mounted file is readable by "other" (its own check ignores that
 * the entrypoint is root), so the file the container sees must be mode 644. This copy is that file; it sits in the same
 * private folder (mode 700) as the real one, so on this computer only its owner can reach it. The server never reads it.
 */
export function ensureContainerCopy(path: string, o: { overwrite?: boolean } = {}): 'same' | 'written' | 'differs' {
  const copy = containerCopyPath(path);
  const text = readFileSync(path, 'utf8');
  if (existsSync(copy) && readFileSync(copy, 'utf8') === text) return 'same';
  // R5-10: a copy that differs may hold the only other copy of the password the database was made with: it is replaced only when the caller
  // says so (a new database, which the copy initialises, or once the main file opened the database), never before
  if (existsSync(copy) && o.overwrite !== true) return 'differs';
  writeFileSync(copy, text, { mode: 0o644 });
  chmodSync(copy, 0o644);
  return 'written';
}

/** The user and password in a text of the form neo4j/<password> (null: not that form). Never part of a message. */
export function parseAuthText(text: string): Auth | null {
  const t = text.trim();
  const at = t.indexOf('/');
  return at < 1 || at === t.length - 1 ? null : { user: t.slice(0, at), password: t.slice(at + 1) };
}

/** R5-10: put the main password file back from its `.container` copy (mode 600; never over an existing file). */
export function restoreFromCopy(path: string): void {
  const text = readFileSync(containerCopyPath(path), 'utf8');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
}

export function readAuthFile(path: string): Auth {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new Error(`the database password file ${path} does not exist. Make it with: pnpm db:up`);
  }
  if ((st.mode & 0o077) !== 0) throw new Error(`the database password file ${path} must be private (mode 600)`);
  const text = readFileSync(path, 'utf8').trim();
  const at = text.indexOf('/');
  if (at < 1 || at === text.length - 1) throw new Error(`the database password file ${path} is not in the form neo4j/<password>`);
  return { user: text.slice(0, at), password: text.slice(at + 1) };
}
