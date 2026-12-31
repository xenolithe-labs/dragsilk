// What is cache and what is judgement (design note 10.1). Git- and registry-derived node types and their edges are a
// rebuildable cache: not in the export nor the backup, no Change rows, rebuilt from git and the project files by the sync. One list,
// used by the export, the removal step and the tests.

/** Node labels of the cache. (Judgement is NOT here: judgements are exported.) */
export const CACHE_LABELS = ['Repository', 'Commit', 'File', 'Folder', 'Package', 'Feature', 'Domain', 'FilePattern', 'Document', 'Tool', 'Command'] as const;

/** Edge types of the cache. `OBSERVED_AT` is cache; the bug's `firstSeenHead`/`firstSeenAt` are properties of the Bug and are exported. */
export const CACHE_EDGES = [
  'IN_REPO', 'CHANGES', 'FOR_WORK', 'FIXES', 'MENTIONS', 'MERGED_BY', 'OBSERVED_AT', 'MOVED_TO', 'OWNED_BY', 'IN_DOMAIN',
  'EXERCISED_BY', 'DOCUMENTED_BY', 'IMPLEMENTS', 'AGENT_TOOL', 'PROVED_BY', 'TAGGED', 'ABOUT_FILE',
] as const;

export const isCacheLabel = (l: string): boolean => (CACHE_LABELS as readonly string[]).includes(l);
export const isCacheEdge = (t: string): boolean => (CACHE_EDGES as readonly string[]).includes(t);

// Observations (test knowledge, design 1.1): what a test run did. Mechanical like the cache, but git cannot rebuild them: they are
// rebuilt from the archived run files (`data/runs/`, part of `dragsilk backup`). Not in the export (D3), no Change rows. A list of its
// own, so removing the cache never touches them. Judgements (the cause of a run) are NOT here.

/** Node labels of the observations. */
export const OBSERVATION_LABELS = ['Run', 'StageResult', 'Failure', 'Test', 'Machine', 'Tier', 'RunFile'] as const;

/** Edge types only observations use. `RAN_FOR` and `OF_PROJECT` are shared with records and are never listed here: an edge that touches an observation is dropped from the export by its end. */
export const OBSERVATION_EDGES = ['ON_MACHINE', 'PART_OF', 'OF_TIER', 'IN_STAGE', 'OF_TEST', 'AT_COMMIT'] as const;

export const isObservationLabel = (l: string): boolean => (OBSERVATION_LABELS as readonly string[]).includes(l);
