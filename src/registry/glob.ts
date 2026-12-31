// The glob matcher for a feature's `exercisedBy` (design note 10): `**` crosses folders, `*` is any run of characters in
// one name, `?` is one character in one name. No braces, no character classes, no negation, at most 200 characters.
// No regular expression is built from the pattern (H1 of SECURITY-S2): a name is matched by the linear two-pointer
// wildcard loop and the folders by a walk over whole path segments with a visited set, so the cost is bounded by
// (pattern segments x path segments x name lengths) whatever the pattern says. `globProblem` also caps the runs of `*`
// in one name and the number of `**`.

export const MAX_GLOB = 200;
const MAX_STAR_RUNS = 3;
const MAX_DOUBLE = 3;

/** Why a pattern is not accepted, or null. */
export function globProblem(g: unknown): string | null {
  if (typeof g !== 'string' || g === '') return 'is empty';
  if (g.length > MAX_GLOB) return `is longer than ${MAX_GLOB} characters`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(g)) return 'has a control character';
  if (g.startsWith('/') || g.startsWith('-') || g.includes('\\')) return 'is not a repository-relative pattern';
  const parts = g.split('/');
  if (parts.includes('..')) return 'has a .. part';
  if (/[{}[\]!]/.test(g)) return 'uses braces, brackets or ! (not supported)';
  let doubles = 0;
  for (const part of parts) {
    if (part === '**') {
      doubles++;
      continue;
    }
    let runs = 0;
    for (let k = 0; k < part.length; k++) {
      if (part[k] === '*') {
        runs++;
        while (part[k + 1] === '*') k++;
      }
    }
    if (runs > MAX_STAR_RUNS) return `has more than ${MAX_STAR_RUNS} * in one name`;
  }
  if (doubles > MAX_DOUBLE) return `has more than ${MAX_DOUBLE} ** parts`;
  return null;
}

/** One name against one pattern name (`*`, `?`, literals): the linear greedy loop with one backtrack point. */
function nameMatches(p: string, s: string): boolean {
  let pi = 0;
  let si = 0;
  let star = -1;
  let mark = 0;
  while (si < s.length) {
    const c = p[pi];
    if (pi < p.length && (c === '?' || (c !== '*' && c === s[si]))) {
      pi++;
      si++;
    } else if (c === '*' && pi < p.length) {
      star = pi++;
      mark = si;
    } else if (star >= 0) {
      pi = star + 1;
      si = ++mark;
    } else return false;
  }
  while (p[pi] === '*') pi++;
  return pi === p.length;
}

type Seg = { rest: true } | { name: string };

/** The matcher of a pattern, without the `globProblem` check (the caller owns the caps). Always bounded. */
export function globMatcher(g: string): (path: string) => boolean {
  const raw = g.split('/');
  // a trailing `/` names a folder: it matches what is inside it, like a final `**`
  if (raw[raw.length - 1] === '') raw[raw.length - 1] = '**';
  const segs: Array<Seg | { any: true }> = [];
  for (const [i, part] of raw.entries()) {
    const last = i === raw.length - 1;
    if (part === '**') {
      const prev = segs[segs.length - 1];
      if (prev && ('any' in prev || 'rest' in prev)) {
        // `**/**` is `**`; a final `**` after a `**/` still needs something inside
        if (last && 'any' in prev) segs[segs.length - 1] = { rest: true };
        continue;
      }
      segs.push(last ? { rest: true } : { any: true });
    } else segs.push({ name: part });
  }
  const endsInName = 'name' in segs[segs.length - 1]!;
  const flat = segs.every((x) => 'name' in x);
  const names = segs.map((s) => ('name' in s ? s.name : ''));
  return (path) => {
    if (path.length > 1024 || path === '') return false;
    const parts = path.split('/');
    if (parts.includes('')) return false;
    const n = parts.length;
    if (flat) {
      if (n !== segs.length) return false;
      for (let i = 0; i < n; i++) if (!nameMatches(names[i]!, parts[i]!)) return false;
      return true;
    }
    // a pattern that ends in a name needs the last name of the path to match it: most paths stop here
    if (endsInName && !nameMatches(names[names.length - 1]!, parts[n - 1]!)) return false;
    const failed = new Set<number>();
    // can segs[pi..] match parts[si..]
    const go = (pi: number, si: number): boolean => {
      const key = pi * (n + 1) + si;
      if (failed.has(key)) return false;
      let ok = false;
      if (pi === segs.length) ok = si === n;
      else {
        const sg = segs[pi]!;
        if ('rest' in sg) ok = si < n;
        else if ('any' in sg) {
          for (let k = si; k <= n && !ok; k++) ok = go(pi + 1, k);
        } else ok = si < n && nameMatches(names[pi]!, parts[si]!) && go(pi + 1, si + 1);
      }
      if (!ok) failed.add(key);
      return ok;
    };
    return go(0, 0);
  };
}

/** The compiled pattern as a function of a repo-relative path. A bad pattern never matches. */
export function compileGlob(g: string): (path: string) => boolean {
  if (globProblem(g) !== null) return () => false;
  return globMatcher(g);
}
