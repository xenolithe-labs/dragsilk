// Round 4, slice 2: the reads of the Features view, a feature page, the features of a record, research and the initiative map
// (graphql/queries/*.graphql). Computed on the server from the registry and git; nothing here writes except through `write` (store).
import featuresQ from '../../graphql/queries/features.graphql?raw';
import featuresTotalQ from '../../graphql/queries/features-total.graphql?raw';
import featureQ from '../../graphql/queries/feature.graphql?raw';
import recordFeaturesQ from '../../graphql/queries/record-features.graphql?raw';
import researchQ from '../../graphql/queries/research.graphql?raw';
import researchListQ from '../../graphql/queries/research-list.graphql?raw';
import researchPageQ from '../../graphql/queries/research-page.graphql?raw';
import initiativeMapQ from '../../graphql/queries/initiative-map.graphql?raw';
import healthQ from '../../graphql/queries/health.graphql?raw';
import { useEffect, useState } from 'react';
import { ApiError, gql } from './graph.ts';
import { readOnly } from './api.ts';
import { cleanText } from './plain.ts';
export { cleanText, plainText, capital } from './plain.ts';

export interface Reach {
  direct: number;
  ownerPackage: number;
  shared: number;
}
export interface FeatureRow {
  id: string;
  domain: string;
  description: string;
  status: string;
  edition: string;
  since: string | null;
  slice: string | null;
  initiative: string | null;
  initiativeRecord: string | null;
  initiativeState: string;
  package: string;
  openBugs: number;
  work: number;
  bugReach: Reach;
  workReach: Reach;
  documents: number;
  noHelpPage: boolean;
  patternNoFiles: boolean;
  agent: string | null;
}
export interface FeatureDomain {
  name: string;
  features: number;
  shipped: number;
  inProgress: number;
  planned: number;
  openBugs: number;
  rows: FeatureRow[];
}
export interface FeaturesView {
  ref: string | null;
  sha: string | null;
  source: string;
  total: number;
  shown: number;
  note: string | null;
  domains: FeatureDomain[];
}
export interface ResearchLocation {
  kind: 'repo' | 'web' | 'vault' | string;
  repo: string | null;
  path: string | null;
  url: string | null;
  vault: string | null;
  vaultPath: string | null;
  text: string;
  gone: boolean;
}
export interface ResearchAbout {
  id: string;
  kind: string;
  title: string;
  state: string;
  source: string;
  by: string | null;
}
export interface ResearchRow {
  id: string;
  title: string;
  summary: string;
  date: string | null;
  state: string;
  origin: string;
  link?: string;
  source?: string;
  by?: string | null;
  addedBy?: string;
  supersededBy: string | null;
  notShown?: string | null;
  location: ResearchLocation;
  about?: ResearchAbout[];
}
export interface ResearchPage extends ResearchRow {
  addedBy: string;
  readme: string | null;
  readmeNote: string | null;
  badAbout: string[];
  about: ResearchAbout[];
}
export interface FeaturePage {
  id: string;
  ref: string;
  sha: string;
  domain: string;
  description: string;
  status: string;
  edition: string;
  since: string | null;
  slice: string | null;
  coverage: string | null;
  package: string;
  noHelpPage: boolean;
  notes: string[];
  packages: { name: string; folder: string | null; note: string | null; odd: boolean }[];
  patterns: { glob: string; files: number }[];
  files: { pattern: number; package: number; shared: number; sharedLimit: number; sharedBy: number; sample: string[] };
  documents: { path: string; type: string; source: string; state: string; anchor: string | null; note: string | null; by: string | null }[];
  commands: { name: string; shared: boolean }[];
  agent: { state: string | null; tool: string | null; reason: string | null };
  initiative: { slug: string | null; title: string | null; record: string | null; state: string };
  bugs: { id: string; title: string; detail: string; reach: string }[];
  work: { id: string; title: string; detail: string; reach: string }[];
  commits: number;
  research: ResearchRow[];
}
export interface FeatureRef {
  id: string;
  description: string;
  status: string;
  domain: string;
  files: number;
}
export interface RecordFeatures {
  id: string;
  kind: string;
  sharedLimit: number;
  shared: number;
  note: string | null;
  direct: FeatureRef[];
  package: FeatureRef[];
}
export interface InitiativeMapRow {
  slug: string;
  title: string;
  status: string;
  record: string | null;
  recordTitle: string | null;
  state: string;
}

const live = (): void => {
  if (readOnly) throw new ApiError('This page is a read-only snapshot.', 0);
};
export const loadFeatures = async (): Promise<FeaturesView> => (live(), await gql<{ featureList: FeaturesView }>(featuresQ, {})).featureList;
export const loadFeature = async (id: string): Promise<FeaturePage | null> => (live(), await gql<{ featurePage: FeaturePage | null }>(featureQ, { id })).featurePage;
export const loadRecordFeatures = async (id: string): Promise<RecordFeatures | null> => (live(), await gql<{ recordFeatures: RecordFeatures | null }>(recordFeaturesQ, { id })).recordFeatures;
export const loadResearchAbout = async (id: string): Promise<ResearchRow[]> => (live(), await gql<{ researchAbout: ResearchRow[] }>(researchQ, { id })).researchAbout;
export const loadResearchList = async (): Promise<ResearchRow[]> =>
  (live(), await gql<{ researchList: ResearchRow[] }>(researchListQ, { about: null, state: null, kind: null, search: null, limit: 500 })).researchList;
export const loadResearchPage = async (id: string): Promise<ResearchPage | null> => (live(), await gql<{ researchPage: ResearchPage | null }>(researchPageQ, { id })).researchPage;
/** D3: the names of the vault roots in the settings (never their folders). */
export const loadVaultRoots = async (): Promise<string[]> => (live(), await gql<{ health: { vaultRoots?: string[] } }>(healthQ, {})).health.vaultRoots ?? [];
export const loadInitiativeMap = async (): Promise<InitiativeMapRow[]> => (live(), await gql<{ initiativeMap: InitiativeMapRow[] }>(initiativeMapQ)).initiativeMap;

export const STATUS_WORD: Record<string, string> = { shipped: 'Shipped', 'in-progress': 'In progress', planned: 'Planned' };
export const DOC_KIND_WORD: Record<string, string> = { help: 'Help', architecture: 'Architecture', 'initiative-plan': 'Initiative plan', board: 'Board', decision: 'Decision', other: 'Other' };
export const LOC_WORD: Record<string, string> = { repo: 'Repository', web: 'Web address', vault: 'Vault' };

/** A web address that is safe to put in an href: http or https only, no credentials. */
export function safeHref(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const x = new URL(cleanText(u));
    if ((x.protocol !== 'http:' && x.protocol !== 'https:') || x.username || x.password) return null;
    return x.href;
  } catch {
    return null;
  }
}
export const hostOf = (u: string | null | undefined): string => {
  try {
    return new URL(u ?? '').host;
  } catch {
    return u ?? '';
  }
};

/** True once the project has a feature list: the Features tab and its menu rows are hidden until then. Re-asked when the data changes. */
export function useHasFeatures(version: number): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    let dead = false;
    gql<{ featureList: { total: number } }>(featuresTotalQ, {}).then(
      (r) => !dead && setHas(r.featureList.total > 0),
      () => !dead && setHas(false),
    );
    return () => {
      dead = true;
    };
  }, [version]);
  return has;
}
