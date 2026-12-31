// The commit contract of a repository's project (PROFILE.md 4.3): trailer names, id patterns and where the rule starts.
// Defined and tested here; briefs 3c to 3f read it (the parsers still use src/git/patterns.ts until brief 3d moves them).
import type { App } from '../graph/core.ts';
import { DEFAULT_ISSUE_ID_PATTERN, DEFAULT_WORK_SLUG_PATTERN, type ProfileCommit } from './schema.ts';

export type RuleStart = ProfileCommit['rule_start'];

export interface CommitContract {
  /** The trailer that names the work item (`Work`). */
  workTrailer: string;
  /** The trailer that names the bug (`Bug`). */
  issueTrailer: string;
  workSlug: RegExp;
  issueId: RegExp;
  /** `all` = every commit is under the rule; or the first commit that adds a marker file; or one commit. */
  ruleStart: RuleStart;
}

/** The contract when no profile names the repository. */
export const DEFAULT_CONTRACT: Readonly<CommitContract> = Object.freeze({
  workTrailer: 'Work',
  issueTrailer: 'Bug',
  workSlug: new RegExp(DEFAULT_WORK_SLUG_PATTERN),
  issueId: new RegExp(DEFAULT_ISSUE_ID_PATTERN),
  ruleStart: 'all' as RuleStart,
});

/** The contract of the profile that holds `repoName`, else DEFAULT_CONTRACT. The patterns were checked when the profile was loaded. */
export function contractOf(app: Pick<App, 'profiles'>, repoName: string): CommitContract {
  const p = app.profiles?.find((x) => x.profile.repos.some((r) => r.name === repoName));
  if (!p) return { ...DEFAULT_CONTRACT };
  const c = p.profile.commit;
  return { workTrailer: c.work_trailer, issueTrailer: c.issue_trailer, workSlug: new RegExp(c.work_slug_pattern), issueId: new RegExp(c.issue_id_pattern), ruleStart: c.rule_start };
}
