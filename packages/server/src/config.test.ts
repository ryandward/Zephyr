/**
 * The two settings a wrong value of would quietly weaken a session: the address that decides whether
 * cookies are marked Secure, and the key the stored tokens are sealed under.
 */
import { fail, ok } from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { ENVIRONMENT } from './__tests__/support.js';
import { readConfig } from './config.js';

const at = (publicUrl: string): unknown => ({
  ZEPHYR_TOKEN_KEY: ENVIRONMENT.ZEPHYR_TOKEN_KEY,
  GITHUB_APP_CLIENT_ID: ENVIRONMENT.GITHUB_APP_CLIENT_ID,
  GITHUB_APP_CLIENT_SECRET: ENVIRONMENT.GITHUB_APP_CLIENT_SECRET,
  ZEPHYR_PUBLIC_URL: publicUrl,
});

const sealedUnder = (key: string): unknown => ({
  ZEPHYR_TOKEN_KEY: key,
  GITHUB_APP_CLIENT_ID: ENVIRONMENT.GITHUB_APP_CLIENT_ID,
  GITHUB_APP_CLIENT_SECRET: ENVIRONMENT.GITHUB_APP_CLIENT_SECRET,
});

const unusable = (problems: ReadonlyArray<unknown>): unknown =>
  fail({ environment: 'unusable', problems });

describe('the configuration', () => {
  it('marks cookies Secure everywhere but a loopback address, and will not serve plain http anywhere else', () => {
    expect(readConfig(at('https://zephyr.example.com'))).toMatchObject(
      ok({ publicUrl: { origin: 'https://zephyr.example.com', secure: true } }),
    );
    expect(readConfig(at('http://localhost:5173'))).toMatchObject(
      ok({ publicUrl: { origin: 'http://localhost:5173', secure: false } }),
    );
    // The control for the refusal below: the same host is accepted the moment it is https.
    expect(readConfig(at('http://zephyr.example.com'))).toEqual(
      unusable(['ZEPHYR_PUBLIC_URL: expected https, or http on a loopback address']),
    );
    expect(readConfig(at('https://zephyr.example.com/zephyr'))).toEqual(
      unusable(['ZEPHYR_PUBLIC_URL: expected an origin with no path, query or fragment']),
    );
  });

  it('refuses to start without a full-length key, since no default could stand in for one', () => {
    expect(readConfig(sealedUnder(ENVIRONMENT.ZEPHYR_TOKEN_KEY))).toMatchObject(
      ok({ tokenKey: { type: 'secret', symmetricKeySize: 32 } }),
    );
    expect(readConfig(sealedUnder(Buffer.alloc(16, 7).toString('base64')))).toEqual(
      unusable(['ZEPHYR_TOKEN_KEY: expected 32 random bytes in base64']),
    );
    // With nothing set, the three secrets are the only variables with no default to fall back on.
    expect(readConfig({})).toEqual(
      unusable([
        expect.stringMatching(/^ZEPHYR_TOKEN_KEY: /),
        expect.stringMatching(/^GITHUB_APP_CLIENT_ID: /),
        expect.stringMatching(/^GITHUB_APP_CLIENT_SECRET: /),
      ]),
    );
  });
});
