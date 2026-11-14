/**
 * GitHub's web application flow for a GitHub App: the address a person is sent to so they can grant
 * access, and the two exchanges at the token endpoint, a code for the first pair of tokens and a
 * refresh token for the next pair.
 *
 * @module
 */
import { fail, ok, type Result } from '@zephyr/shared';
import type { Fetch } from './client.js';
import type { RefreshToken, Tokens } from './tokens.js';
import { WireGrant } from './wire.js';

const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const USER_AGENT = 'zephyr';
const TIMEOUT_MS = 15_000;

/** GitHub's word for a code that was already used, has expired, or was issued for another verifier. */
const STALE_CODE = 'bad_verification_code';
/** GitHub's word for a refresh token that was already used, has expired, or belongs to a revoked grant. */
const DEAD_REFRESH_TOKEN = 'bad_refresh_token';

export type LoginDeps = {
  readonly fetch: Fetch;
  readonly now: () => Date;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Where GitHub sends the person back to. It has to be one of the App's registered callback URLs. */
  readonly redirectUri: string;
};

/** GitHub issued nothing because what the person held is no longer good. Starting over is the answer. */
export type Refused = { readonly grant: 'refused' };
const REFUSED: Refused = { grant: 'refused' };

/**
 * Why the token endpoint issued nothing. `refused` is the person's to fix, by signing in again.
 * `unexpected` is not theirs: GitHub was failing, or it turned down the service's own configuration
 * (a wrong client secret, a callback URL the App does not list, tokens that never expire). It says
 * nothing about whether what the person held is still good, and `detail` is GitHub's word, for the log.
 */
export type NoGrant = Refused | { readonly grant: 'unexpected'; readonly detail: string };

export type GitHubLogin = {
  /** The page that asks the person to grant access, bound to this `state` and PKCE `challenge`. */
  readonly authorizeUrl: (state: string, challenge: string) => string;
  /** Trades the code GitHub sent back for the first pair of tokens. `verifier` is what the challenge was made from. */
  readonly exchange: (code: string, verifier: string) => Promise<Result<Tokens, NoGrant>>;
  /** Trades a refresh token for the next pair. GitHub retires the old pair as it answers. */
  readonly refresh: (refreshToken: RefreshToken) => Promise<Result<Tokens, NoGrant>>;
};

type Pairs = ReadonlyArray<readonly [name: string, value: string]>;

const encode = (pairs: Pairs): string => {
  const params = new URLSearchParams();
  pairs.forEach(([name, value]) => params.append(name, value));
  return params.toString();
};

/**
 * Asks the token endpoint for a grant. Exactly one refusal says what the person held went stale,
 * and `stale` is GitHub's word for it in this exchange. Any other refusal (a wrong client secret, a
 * callback URL the App does not list) is the service's own configuration, and it comes back as
 * `unexpected` with GitHub's word for it.
 */
const grant = async (
  deps: LoginDeps,
  pairs: Pairs,
  stale: string,
): Promise<Result<Tokens, NoGrant>> => {
  const headers = new Headers();
  headers.set('accept', 'application/json');
  headers.set('content-type', 'application/x-www-form-urlencoded');
  headers.set('user-agent', USER_AGENT);
  const asked = deps.now().getTime();
  const response = await deps.fetch(TOKEN_URL, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: encode(
      pairs.concat([
        ['client_id', deps.clientId],
        ['client_secret', deps.clientSecret],
      ]),
    ),
  });
  if (response.status !== 200) {
    return fail({
      grant: 'unexpected',
      detail: `GitHub answered ${response.status} to the token exchange: ${await response.text()}`,
    });
  }
  const reply = WireGrant.parse(await response.json());
  switch (reply.grant) {
    case 'issued':
      return ok({
        accessToken: reply.accessToken,
        accessExpiresAt: asked + reply.accessSeconds * 1000,
        refreshToken: reply.refreshToken,
        refreshExpiresAt: asked + reply.refreshSeconds * 1000,
      });
    case 'refused':
      return reply.error === stale
        ? fail(REFUSED)
        : fail({ grant: 'unexpected', detail: `GitHub refused the token exchange: ${reply.error}` });
    case 'unexpiring':
      return fail({
        grant: 'unexpected',
        detail:
          "GitHub issued a token that never expires. Turn on 'Expire user authorization tokens' under the GitHub App's optional features: Zephyr only stores tokens it can rotate.",
      });
  }
};

export const githubLogin = (deps: LoginDeps): GitHubLogin => ({
  authorizeUrl: (state, challenge) =>
    `${AUTHORIZE_URL}?${encode([
      ['client_id', deps.clientId],
      ['redirect_uri', deps.redirectUri],
      ['state', state],
      ['code_challenge', challenge],
      ['code_challenge_method', 'S256'],
    ])}`,
  exchange: (code, verifier) =>
    grant(
      deps,
      [
        ['code', code],
        ['code_verifier', verifier],
        ['redirect_uri', deps.redirectUri],
      ],
      STALE_CODE,
    ),
  refresh: (refreshToken) =>
    grant(
      deps,
      [
        ['grant_type', 'refresh_token'],
        ['refresh_token', refreshToken],
      ],
      DEAD_REFRESH_TOKEN,
    ),
});
