// Is the folder on a drive that is connected? A folder under /Volumes/<name> counts only when /Volumes/<name> is its
// own mount (its device differs from the startup disk's): an unplugged drive leaves an empty folder behind on some
// systems, and a plain "does it exist" check would then write onto the startup disk. Any other folder counts when it
// exists or its parent does (it is made when the backup runs).
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function isMounted(dir: string): boolean {
  const full = resolve(dir);
  const m = /^(\/Volumes\/[^/]+)(\/|$)/.exec(full);
  try {
    if (m) {
      const root = m[1]!;
      return existsSync(root) && statSync(root).dev !== statSync('/').dev;
    }
  } catch {
    return false;
  }
  return existsSync(full) || existsSync(dirname(full));
}
