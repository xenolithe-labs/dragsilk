// The standard places of a project's files, in ONE place: the profile schema's defaults, the readers and `project:init` all use these.
// (A leaf file: it imports nothing, so the schema and the readers can both take it without a cycle.)

/** `sources.bugs.path`: the folder of bug files, relative to a checkout. */
export const DEFAULT_BUGS_PATH = '.dragsilk/bugs';
/** `sources.features.path` when `location` is "repo": the features file, relative to the repository. */
export const DEFAULT_REPO_MANIFEST = '.dragsilk/features.json';
/** `sources.research.path`: the folder that holds research topics (`<folder>/<topic>/README.md`). */
export const DEFAULT_RESEARCH_FOLDER = 'docs/research';
