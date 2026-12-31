// A counter per app that says "what the card markers were computed from has changed": a git sync, a link, an unlink, a
// re-check. The marker pass (code-check.ts) compares it with the one it started from. Kept apart so the writers can bump
// it without importing the check.
import type { App } from './core.ts';

const gens = new WeakMap<App, number>();

export const codeGeneration = (app: App): number => gens.get(app) ?? 0;
export const bumpCodeGeneration = (app: App): void => void gens.set(app, codeGeneration(app) + 1);
