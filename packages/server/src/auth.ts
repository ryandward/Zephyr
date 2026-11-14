/**
 * Signing in and out, and the one place a request's identity is decided. A person proves who they are
 * to GitHub, never to Zephyr: the service sends them to GitHub's own page, takes back a code, and
 * trades it for tokens it then keeps to itself. The browser only ever holds an opaque session id in a
 * cookie that scripts cannot read.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fail, ok, orFail, type ApiError, type Result } from '@zephyr/shared';
import express, {
  type CookieOptions,
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from 'express';
import { z } from 'zod';
import type { PublicUrl } from './config.js';
import type { GitHubLogin } from './github/login.js';
import type { AccessToken } from './github/tokens.js';
import { Principal } from './principal.js';
import { SESSION_MS, SessionId, type Accounts } from './store/accounts.js';

export type AuthDeps = {
  readonly login: GitHubLogin;
  readonly accounts: Accounts;
  /** Asks GitHub who a freshly issued token belongs to. */
  readonly viewer: (accessToken: AccessToken) => Promise<Result<Principal, ApiError>>;
  readonly publicUrl: PublicUrl;
};

/** How long a person has to come back from GitHub's page before the login they started lapses. */
const LOGIN_MS = 10 * 60 * 1000;

const NOT_SENT = { cookie: 'not_sent' } as const;

/**
 * Over https the `__Host-` prefix makes the browser refuse the cookie unless it is Secure, has no
 * Domain and covers the whole site, so no sibling subdomain can plant one. Plain http only happens on
 * a loopback address (the config refuses it anywhere else), where the prefix cannot be used.
 */
const cookieName = (publicUrl: PublicUrl, name: string): string =>
  publicUrl.secure ? `__Host-${name}` : name;

const sessionCookie = (publicUrl: PublicUrl): string => cookieName(publicUrl, 'zephyr_session');
const loginCookie = (publicUrl: PublicUrl): string => cookieName(publicUrl, 'zephyr_login');

/**
 * `SameSite=Lax` keeps both cookies off every cross-site request except a top-level navigation,
 * which is what GitHub's redirect back to the callback is.
 */
const cookieOptions = (publicUrl: PublicUrl): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: publicUrl.secure,
  path: '/',
});

const lasting = (publicUrl: PublicUrl, maxAge: number): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: publicUrl.secure,
  path: '/',
  maxAge,
});

const cookieNamed = (req: Request, name: string): Result<string, typeof NOT_SENT> => {
  const header = orFail(req.get('cookie'), NOT_SENT);
  if (!header.ok) return header;
  const prefix = `${name}=`;
  const pair = orFail(
    header.value
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix)),
    NOT_SENT,
  );
  return pair.ok ? ok(pair.value.slice(prefix.length)) : pair;
};

const sessionOf = (deps: AuthDeps, req: Request): Result<SessionId, typeof NOT_SENT> => {
  const cookie = cookieNamed(req, sessionCookie(deps.publicUrl));
  if (!cookie.ok) return cookie;
  const sessionId = SessionId.safeParse(cookie.value);
  return sessionId.success ? ok(sessionId.data) : fail(NOT_SENT);
};

/**
 * Looks up the request's session and, when it names a signed-in person, hands them to the routes
 * that follow as `res.locals.user`. It refuses nothing itself: a request with no session simply
 * arrives with no principal, and `principalOf` is where that becomes an answer.
 */
export const authenticate =
  (deps: AuthDeps) =>
  async (
    req: Request,
    res: Response<unknown, { user: Principal }>,
    next: NextFunction,
  ): Promise<void> => {
    const sessionId = sessionOf(deps, req);
    if (!sessionId.ok) return next();
    const principal = await deps.accounts.principal(sessionId.value);
    if (!principal.ok) return next();
    res.locals.user = principal.value;
    return next();
  };

/** Reads the principal `authenticate` handed over. Express types the bag as `any`, so it is parsed again here. */
export const principalOf = (res: Response): Result<Principal, ApiError> => {
  const principal = Principal.safeParse(res.locals.user);
  return principal.success ? ok(principal.data) : fail({ reason: 'unauthenticated' });
};

const nonce = (): string => randomBytes(32).toString('base64url');

/** PKCE's S256: the challenge GitHub is shown is the SHA-256 of a verifier only this browser's cookie holds. */
const challengeOf = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');

/** What `nonce` makes: 32 random bytes in base64url, an alphabet with no dot in it. */
const Nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** What the login cookie carries from the first leg to the callback: the `state` and the PKCE verifier, around one dot. */
const PendingLogin = z
  .string()
  .transform((text) => text.split('.'))
  .pipe(z.tuple([Nonce, Nonce]))
  .transform(([state, verifier]) => ({ state, verifier }));

/** GitHub comes back with a code beside the state it was given, or with the reason the person gave none. */
const Callback = z.union([
  z
    .object({ code: z.string().min(1), state: z.string().min(1) })
    .transform((query) => ({ answer: 'granted' as const, code: query.code, state: query.state })),
  z.object({ error: z.string().min(1) }).transform(() => ({ answer: 'declined' as const })),
]);

const sameText = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * The ways a callback ends without a session. `stale` covers every case where this browser holds no
 * login the callback matches: none was started here, it lapsed, the state differs, or GitHub no
 * longer honours the code. Each has the same answer, starting again.
 */
type LoginFailure =
  | { readonly login: 'declined' }
  | { readonly login: 'stale' }
  | { readonly login: 'unconfirmed'; readonly error: ApiError };

const STALE = { login: 'stale' } as const;

/**
 * Finishes a login. The `state` in the query has to be the one this browser's cookie holds, which is
 * what proves the person coming back is the one who left; the verifier beside it is what proves to
 * GitHub that the code is being redeemed by the service that asked for it.
 */
const completeLogin = async (
  deps: AuthDeps,
  req: Request,
): Promise<Result<SessionId, LoginFailure>> => {
  const callback = Callback.safeParse(req.query);
  if (!callback.success) return fail(STALE);
  switch (callback.data.answer) {
    case 'declined':
      return fail({ login: 'declined' });
    case 'granted': {
      const cookie = cookieNamed(req, loginCookie(deps.publicUrl));
      if (!cookie.ok) return fail(STALE);
      const pending = PendingLogin.safeParse(cookie.value);
      if (!pending.success) return fail(STALE);
      if (!sameText(pending.data.state, callback.data.state)) return fail(STALE);
      const tokens = await deps.login.exchange(callback.data.code, pending.data.verifier);
      if (!tokens.ok) return fail(STALE);
      const viewer = await deps.viewer(tokens.value.accessToken);
      if (!viewer.ok) return fail({ login: 'unconfirmed', error: viewer.error });
      return ok(await deps.accounts.signIn(viewer.value, tokens.value));
    }
  }
};

const say = (res: Response, status: number, text: string): void => {
  res.status(status).type('text/plain').send(text);
};

const refuse = (res: Response, failure: LoginFailure): void => {
  switch (failure.login) {
    case 'declined':
      return res.redirect(303, '/');
    case 'stale':
      return say(
        res,
        400,
        'This sign-in was not started in this browser, or it has lapsed. Go back to Zephyr and sign in again.',
      );
    case 'unconfirmed':
      return say(
        res,
        503,
        `GitHub granted access but would not say whose it is (${failure.error.reason}). Go back to Zephyr and sign in again.`,
      );
  }
};

/** The routes under `/auth`. None of them is ever cached, and none of them answers with a token. */
export const authRoutes = (deps: AuthDeps): Router => {
  const router = express.Router();

  router.use((_req, res, next) => {
    res.set('cache-control', 'no-store');
    next();
  });

  router.get('/github', (_req, res) => {
    const state = nonce();
    const verifier = nonce();
    res.cookie(
      loginCookie(deps.publicUrl),
      `${state}.${verifier}`,
      lasting(deps.publicUrl, LOGIN_MS),
    );
    res.redirect(302, deps.login.authorizeUrl(state, challengeOf(verifier)));
  });

  router.get('/github/callback', async (req, res) => {
    const sessionId = await completeLogin(deps, req);
    // A login is good for one callback, whichever way that callback ends.
    res.clearCookie(loginCookie(deps.publicUrl), cookieOptions(deps.publicUrl));
    if (!sessionId.ok) return refuse(res, sessionId.error);
    res.cookie(sessionCookie(deps.publicUrl), sessionId.value, lasting(deps.publicUrl, SESSION_MS));
    return res.redirect(303, '/');
  });

  router.post('/logout', async (req, res) => {
    const sessionId = sessionOf(deps, req);
    if (sessionId.ok) await deps.accounts.signOut(sessionId.value);
    res.clearCookie(sessionCookie(deps.publicUrl), cookieOptions(deps.publicUrl));
    res.redirect(303, '/');
  });

  return router;
};
