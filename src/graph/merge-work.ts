// What "this merge has a work item" means, in ONE place: `dragsilk doctor` leaves a merge out of "Merged branches with no work item"
// when it has one, and `dragsilk link-merge` refuses a merge that has one. Two copies of this rule disagreed once (the first live use
// of link-merge refused six merges that doctor still listed), so both read this fragment.
//
// A merge commit `c` has a work item when any of these holds:
//   - a work item was recorded as merged by it (MERGED_BY; the sync makes one per work item and release branch),
//   - it names its work itself, a `Work:` line on the merge commit (FOR_WORK), also when the sync made no MERGED_BY because the
//     work item already has a merge into that branch,
//   - the branch it merged has a work item on it (a planned branch).
// A hand judgement (`dragsilk link-merge`) is checked apart: it says who linked the merge and why.
export const MERGE_HAS_WORK = `(
  EXISTS { MATCH (:Work)-[:MERGED_BY]->(c) }
  OR EXISTS { MATCH (c)-[:FOR_WORK]->(:Work) }
  OR (c.mergeBranch IS NOT NULL AND EXISTS { MATCH (:Work)-[:ON_BRANCH]->(b:Branch) WHERE b.id = c.mergeBranch })
)`;

/** The work items that make `MERGE_HAS_WORK` true for the commit `c`, for a message. */
export const MERGE_WORK_IDS = `[(w:Work)-[:MERGED_BY]->(c) | w.id] + [(c)-[:FOR_WORK]->(w2:Work) | w2.id] + (CASE WHEN c.mergeBranch IS NULL THEN [] ELSE [(w3:Work)-[:ON_BRANCH]->(b3:Branch) WHERE b3.id = c.mergeBranch | w3.id] END)`;
