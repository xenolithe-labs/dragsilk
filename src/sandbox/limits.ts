// Limits of one sandboxed program (docs/mcp.md). The owner's rule: limits are settings, with
// defaults in one place. The settings `sandbox_time_ms`, `sandbox_memory_mb`, `sandbox_output_kb` and `sandbox_max_calls`
// (src/config.ts) are turned into these by `sandboxLimitsOf`; a caller passes the parts it wants to change and the rest
// comes from the defaults here.
import { z } from 'zod';

/** Wall time of one program, from the moment it starts running in the child (ms). */
export const DEFAULT_SANDBOX_TIME_MS = 5_000;
/** Memory the interpreter may allocate for one program (bytes). */
export const DEFAULT_SANDBOX_MEMORY_BYTES = 32 * 1024 * 1024;
/** The program's printed lines plus its returned value, as UTF-8 bytes. */
export const DEFAULT_SANDBOX_OUTPUT_BYTES = 64 * 1024;
/** Calls of the injected `call` function in one program. */
export const DEFAULT_SANDBOX_MAX_CALLS = 100;
/** Writes (calls of an operation that records something) in one program: far below the calls, because a write has no undo by the owner. */
export const DEFAULT_SANDBOX_MAX_WRITES = 20;

export const SandboxLimitsSchema = z.object({
  timeMs: z.number().int().min(50).max(10 * 60_000).default(DEFAULT_SANDBOX_TIME_MS),
  memoryBytes: z
    .number()
    .int()
    .min(1024 * 1024)
    .max(1024 * 1024 * 1024)
    .default(DEFAULT_SANDBOX_MEMORY_BYTES),
  outputBytes: z
    .number()
    .int()
    .min(16)
    .max(16 * 1024 * 1024)
    .default(DEFAULT_SANDBOX_OUTPUT_BYTES),
  maxCalls: z.number().int().min(0).max(100_000).default(DEFAULT_SANDBOX_MAX_CALLS),
  maxWrites: z.number().int().min(0).max(100_000).default(DEFAULT_SANDBOX_MAX_WRITES),
});
export type SandboxLimits = z.infer<typeof SandboxLimitsSchema>;
export type SandboxLimitsInput = z.input<typeof SandboxLimitsSchema>;

/** The settings of src/config.ts that hold the limits (absent: the default). Their ranges sit inside the schema's above. */
export interface SandboxSettings {
  sandbox_time_ms?: number | undefined;
  sandbox_memory_mb?: number | undefined;
  sandbox_output_kb?: number | undefined;
  sandbox_max_calls?: number | undefined;
  sandbox_max_writes?: number | undefined;
}

/** The limits the settings ask for, defaults filled in. */
export function sandboxLimitsOf(s: SandboxSettings): SandboxLimits {
  return parseSandboxLimits({
    ...(s.sandbox_time_ms !== undefined ? { timeMs: s.sandbox_time_ms } : {}),
    ...(s.sandbox_memory_mb !== undefined ? { memoryBytes: s.sandbox_memory_mb * 1024 * 1024 } : {}),
    ...(s.sandbox_output_kb !== undefined ? { outputBytes: s.sandbox_output_kb * 1024 } : {}),
    ...(s.sandbox_max_calls !== undefined ? { maxCalls: s.sandbox_max_calls } : {}),
    ...(s.sandbox_max_writes !== undefined ? { maxWrites: s.sandbox_max_writes } : {}),
  });
}

/** Defaults filled in, out-of-range values refused (throws a ZodError: a caller's mistake, not the program's). */
export function parseSandboxLimits(input: SandboxLimitsInput = {}): SandboxLimits {
  return Object.freeze(SandboxLimitsSchema.parse(input));
}
