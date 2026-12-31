// What `dragsilk evidence` may copy into the evidence folder (from where the agent says): a plain file, no symlink, not
// under a `.secrets` folder, not larger than the upload cap. An agent that is told to attach a file must not be able to
// publish the tracker's passwords through it (the page serves everything in the evidence folder).
import { lstatSync, realpathSync } from 'node:fs';
import { sep } from 'node:path';

export const MAX_EVIDENCE_BYTES = 200 * 1024 * 1024;

/** The reason this file may not be copied, or null. */
export function evidenceSourceProblem(src: string, cap = MAX_EVIDENCE_BYTES): string | null {
  let st;
  try {
    st = lstatSync(src);
  } catch {
    return `not a file: ${src}`;
  }
  if (st.isSymbolicLink()) return `${src} is a symbolic link: give the file itself`;
  if (!st.isFile()) return `not a file: ${src}`;
  let real: string;
  try {
    real = realpathSync(src);
  } catch {
    return `not a file: ${src}`;
  }
  if (real.split(sep).includes('.secrets')) return `${src} is inside a .secrets folder: such files are never copied`;
  if (st.size > cap) return `${src} is larger than ${Math.round(cap / (1024 * 1024))} MB`;
  return null;
}
