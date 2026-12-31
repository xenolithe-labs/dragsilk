// The lines between the runner (src/sandbox/run.ts) and its child (src/sandbox/child.mts): one JSON object per line,
// parent to child on stdin, child to parent on stdout. The child only imports the types (erased at run time), so it
// reads no project file besides its own. The parent parses every child line with the schema below: the child is
// treated as hostile, in case the WebAssembly boundary did not hold.
import { z } from 'zod';
import type { SandboxLimits } from './limits.ts';

/** Why a program did not give a result. */
export type SandboxErrorKind = 'time' | 'memory' | 'output' | 'calls' | 'program' | 'crash';

export type ToChild =
  | { t: 'run'; source: string; limits: SandboxLimits; coreUrl: string; variantUrl: string }
  | { t: 'reply'; id: number; ok: true; value: string }
  | { t: 'reply'; id: number; ok: false; message: string; code: string | null };

export type FromChild =
  | { t: 'call'; id: number; op: string; args: string }
  | { t: 'done'; ok: true; value: string; logs: string[] }
  | { t: 'done'; ok: false; kind: SandboxErrorKind; message: string; stack: string | null; logs: string[] };

const MAX_OP = 200;

export const FromChildSchema = z.union([
  z.object({ t: z.literal('call'), id: z.number().int().min(1), op: z.string().min(1).max(MAX_OP), args: z.string() }),
  z.object({ t: z.literal('done'), ok: z.literal(true), value: z.string(), logs: z.array(z.string()) }),
  z.object({
    t: z.literal('done'),
    ok: z.literal(false),
    kind: z.enum(['time', 'memory', 'output', 'calls', 'program', 'crash']),
    message: z.string(),
    stack: z.string().nullable(),
    logs: z.array(z.string()),
  }),
]);
