// How an error of the database driver is sorted: down, password refused (also "too many wrong passwords in a row"), or a fault.
import { describe, expect, it } from 'vitest';
import { isAuthRefused, isDbDown } from '../src/db/driver.ts';

const neoError = (code: string, message: string): Error & { code: string } => Object.assign(new Error(message), { code });

describe('isAuthRefused', () => {
  it('knows a refused password and the lock-out that follows several of them, at any depth', () => {
    expect(isAuthRefused(neoError('Neo.ClientError.Security.Unauthorized', 'The client is unauthorized due to authentication failure.'))).toBe(true);
    expect(isAuthRefused(neoError('Neo.ClientError.Security.AuthenticationRateLimit', 'The client has provided incorrect authentication details too many times in a row.'))).toBe(true);
    // the library may hand the driver's error on as the cause or as the original error of a GraphQL error
    expect(isAuthRefused({ message: 'x', originalError: neoError('Neo.ClientError.Security.AuthenticationRateLimit', 'x') })).toBe(true);
    expect(isAuthRefused({ message: 'The client has provided incorrect authentication details too many times in a row.' })).toBe(true);
  });
  it('does not take another error for one', () => {
    expect(isAuthRefused(neoError('Neo.ClientError.Statement.SyntaxError', 'Invalid input'))).toBe(false);
    expect(isAuthRefused(new Error('boom'))).toBe(false);
    expect(isAuthRefused(null)).toBe(false);
    expect(isAuthRefused('text')).toBe(false);
  });
});

describe('isDbDown', () => {
  it('knows a database that cannot be reached', () => {
    expect(isDbDown(neoError('ServiceUnavailable', 'Failed to connect to server'))).toBe(true);
    expect(isDbDown({ originalError: neoError('ECONNREFUSED', 'x') })).toBe(true);
    expect(isDbDown(neoError('Neo.ClientError.Security.Unauthorized', 'x'))).toBe(false);
  });
});
