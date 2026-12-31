// The internal contract of a source (SOURCES.md 2): one pass inside the sync, and the doctor lists the source owns.
// Internal only: no project implements it.
import type { App, Done } from '../graph/core.ts';
import type { DoctorListMaker } from '../graph/doctor.ts';

export type SourceKey = 'bugs' | 'research' | 'features' | 'runs';

/** The existing doctor list maker (`extra` in graph/doctor.ts); not a second type. */
export type DoctorMaker = DoctorListMaker;

export interface SourceRunner {
  key: SourceKey;
  /** One pass inside the sync. Never throws: a failure is the returned line; the next sync retries. `done` is set by the bugs source (the change and run id of the answer). */
  sync(app: App, by: string): Promise<{ line: string; done?: Done }>;
  /** The doctor lists this source owns, assembled only when the source is configured (for now registered by each list file). */
  doctor?: DoctorMaker[];
}
