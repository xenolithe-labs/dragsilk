// The shape of one feature as the features import works with it (read from the manifest, `manifest.ts` `featuresOf`), and the
// id rules every reader shares (FORMATS.md 1: a feature id is `<domain>.<name>`).

export const DOCUMENT_TYPES = ['help', 'architecture', 'initiative-plan', 'board', 'decision', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** `<domain>.<kebab-name>`, at most 120 characters, no leading dash. */
export const FEATURE_ID_RE = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/;
export const MAX_FEATURE_ID = 120;
export const isFeatureId = (s: unknown): s is string => typeof s === 'string' && s.length <= MAX_FEATURE_ID && FEATURE_ID_RE.test(s);
/** All file patterns of a manifest together (M2 of SECURITY-S2). */
export const MAX_TOTAL_PATTERNS = 3000;

export interface RegDocument {
  path: string;
  type: DocumentType;
  note: string | null;
}

export interface RegFeature {
  id: string;
  /** The manifest's `domain`. */
  area: string;
  /** `attributes.edition`, or '' (the `--edition` filter reads it until attribute filters are general). */
  edition: string;
  status: string;
  /** The manifest's `packages`, joined with ` + ` (what the page shows). */
  package: string;
  /** The manifest's `packages`: package names of `packages[]`, or folders of the repository. */
  packages: string[];
  description: string;
  since: string | null;
  initiative: string | null;
  slice: string | null;
  /** The `help` file (a repository path), or null. */
  docs: string | null;
  coverage: string | null;
  /** The manifest's `files` (globs). */
  exercisedBy: string[];
  documents: RegDocument[];
  agent: { state: 'built' | 'owed' | 'never'; tool: string | null; reason: string | null } | null;
}

/** A doctor line of the features import (not about one record). Never file text, only shapes and repository paths. */
export interface RegistryIssue {
  file: string;
  where: string;
  kind: string;
  why: string;
  line: number | null;
  /** true: a needed value was refused; false: for information. */
  needed: boolean;
}
