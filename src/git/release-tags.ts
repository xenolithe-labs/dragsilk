// How a release tag is named (work state from facts). The tracker holds a release as `<project>@<version>`; a repository names the
// tag of that release by a pattern with `{version}` once in it. The default is `v{version}`: tag v0.7.1 is version 0.7.1. Nothing about
// one product is written here: a repository's own setting (`repos[].tag_pattern`, or `release_tag_pattern`) replaces it.
export const DEFAULT_TAG_PATTERN = 'v{version}';
/** What a version looks like inside a tag: 0.7.1, 0.8, 1.0.0-rc1. */
const VERSION_SOURCE = '(\\d+\\.\\d+(?:\\.\\d+)?(?:-[a-z0-9]+)?)';
const PLAIN = /^[A-Za-z0-9._\-/]*$/;

/** Why a tag pattern cannot be used, or null. */
export function tagPatternProblem(pattern: string): string | null {
  const at = pattern.indexOf('{version}');
  if (at < 0 || pattern.indexOf('{version}', at + 1) >= 0) return 'it must hold {version} exactly once';
  const rest = pattern.replace('{version}', '');
  if (!PLAIN.test(rest)) return 'around {version} it may hold only letters, digits and . _ - /';
  return null;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

/** The matcher of a pattern: a full ref name (`refs/tags/v0.7.1`) to `{tag, version}`, or null for any other ref. */
export function tagMatcher(pattern: string): (ref: string) => { tag: string; version: string } | null {
  if (tagPatternProblem(pattern) !== null) return () => null;
  const [pre = '', post = ''] = pattern.split('{version}');
  const re = new RegExp(`^refs/tags/(${escape(pre)}${VERSION_SOURCE}${escape(post)})$`);
  return (ref) => {
    const m = re.exec(ref);
    return m ? { tag: m[1]!, version: m[2]! } : null;
  };
}
