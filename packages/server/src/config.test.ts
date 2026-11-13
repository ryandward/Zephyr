/**
 * The two settings a wrong value of would quietly weaken a session: the address that decides whether
 * cookies are marked Secure, and the key the stored tokens are sealed under.
 */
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

describe('the configuration', () => {
  it('marks cookies Secure everywhere but a loopback address, and will not serve plain http anywhere else', () => {
    expect(readConfig(at('https://zephyr.example.com')).publicUrl).toEqual({
      origin: 'https://zephyr.example.com',
      secure: true,
    });
    expect(readConfig(at('http://localhost:5173')).publicUrl).toEqual({
      origin: 'http://localhost:5173',
      secure: false,
    });
    // The control for the refusal below: the same host is accepted the moment it is https.
    expect(() => readConfig(at('http://zephyr.example.com'))).toThrow('loopback');
    expect(() => readConfig(at('https://zephyr.example.com/zephyr'))).toThrow('no path');
  });

  it('refuses to start without a full-length key, since no default could stand in for one', () => {
    expect(readConfig(sealedUnder(ENVIRONMENT.ZEPHYR_TOKEN_KEY)).tokenKey.symmetricKeySize).toBe(32);
    expect(() => readConfig(sealedUnder(Buffer.alloc(16, 7).toString('base64')))).toThrow(
      '32 random bytes',
    );
    expect(() => readConfig({})).toThrow('ZEPHYR_TOKEN_KEY');
  });
});
