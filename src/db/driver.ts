import neo4j, { type Driver } from 'neo4j-driver';
import { Refusal } from '../graph/errors.ts';
import type { Auth } from './auth.ts';

/** Short timeouts: "the database is down" must be an answer in seconds, not half a minute of retries. */
export function makeDriver(uri: string, auth: Auth): Driver {
  return neo4j.driver(uri, neo4j.auth.basic(auth.user, auth.password), {
    maxTransactionRetryTime: 3000,
    connectionTimeout: 3000,
    connectionAcquisitionTimeout: 6000,
    userAgent: 'dragsilk',
  });
}

/**
 * A Refusal (or a GraphQL error made from one) says what a CALLER sent, often with the caller's own words in it: its text
 * must never decide that the database is down. Neither does a code the tracker itself put on an answer.
 */
function isRefusal(e: object): boolean {
  if (e instanceof Refusal) return true;
  const o = e as { originalError?: unknown; extensions?: { code?: unknown } };
  if (o.originalError instanceof Refusal) return true;
  const code = o.extensions?.code;
  return code === 'BAD_INPUT' || code === 'NOT_FOUND' || code === 'REFUSED' || code === 'TOO_LARGE' || code === 'BAD_REQUEST';
}

const DOWN_CODES = new Set(['ServiceUnavailable', 'SessionExpired', 'ECONNREFUSED', 'ECONNRESET']);
const DOWN_TEXT = /ServiceUnavailable|ECONNREFUSED|Could not perform discovery|Failed to connect|Connection (was )?closed|connection acquisition timed out|Pool is closed/i;

/** True when the error means the database cannot be reached (so the answer is 503 DB_DOWN, not a bug). */
export function isDbDown(e: unknown, depth = 0): boolean {
  if (depth > 5 || e === null || typeof e !== 'object' || isRefusal(e)) return false;
  const o = e as { code?: unknown; message?: unknown; cause?: unknown; originalError?: unknown };
  if (typeof o.code === 'string' && DOWN_CODES.has(o.code)) return true;
  if (typeof o.message === 'string' && DOWN_TEXT.test(o.message)) return true;
  return isDbDown(o.cause, depth + 1) || isDbDown(o.originalError, depth + 1);
}

/** What a script (not the server) says when the database is down: one plain line and the command that starts it, never the driver's text. */
export const DB_DOWN_LINE = 'the database does not answer. Start it with "pnpm bootstrap" (it is also started by "pnpm start"), then run this again.';

/** The text a script prints for a failure: the plain database line when the database cannot be reached, else the error's own message. */
export function failureText(e: unknown): string {
  return isDbDown(e) ? DB_DOWN_LINE : e instanceof Error ? e.message : String(e);
}

const AUTH_CODES = new Set(['Neo.ClientError.Security.Unauthorized', 'Neo.ClientError.Security.AuthenticationRateLimit']);
const AUTH_TEXT = /incorrect authentication details too many times/i;

/** The password was refused, or refused so often that the database now locks the user out for a few seconds: both are "not now", not a fault. */
export function isAuthRefused(e: unknown, depth = 0): boolean {
  if (depth > 5 || e === null || typeof e !== 'object' || isRefusal(e)) return false;
  const o = e as { code?: unknown; message?: unknown; cause?: unknown; originalError?: unknown };
  if (typeof o.code === 'string' && AUTH_CODES.has(o.code)) return true;
  if (typeof o.message === 'string' && AUTH_TEXT.test(o.message)) return true;
  return isAuthRefused(o.cause, depth + 1) || isAuthRefused(o.originalError, depth + 1);
}
