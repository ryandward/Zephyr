/**
 * The process environment, read once at startup. This schema is the only place a missing variable
 * gets its default, and the three that have none are the secrets no default could stand in for.
 *
 * @module
 */
import { createSecretKey, type KeyObject } from 'node:crypto';
import { fail, ok, RepoSlugText, type RepoSlug, type Result } from '@zephyr/shared';
import { z } from 'zod';

/** The three public repos this slice is tested against. */
const DEFAULT_PUBLIC_REPOS = 'epi2me-labs/wf-clone-validation,seqeralabs/nf-canary,nf-core/rnaseq';

const PublicRepos = z
  .string()
  .transform((list) =>
    list
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== ''),
  )
  .pipe(z.array(RepoSlugText).min(1))
  .readonly();

const LOOPBACK: ReadonlyArray<string> = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * The address people type to reach the service. It decides the callback URL GitHub sends them back
 * to, the origin a write has to come from, and whether the cookies are marked Secure. Plain http is
 * accepted on a loopback address only, where no network carries the session cookie.
 */
const PublicUrl = z
  .url()
  .transform((text) => new URL(text))
  .refine(
    (url) =>
      url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.includes(url.hostname)),
    'expected https, or http on a loopback address',
  )
  .refine(
    (url) => url.pathname === '/' && url.search === '' && url.hash === '',
    'expected an origin with no path, query or fragment',
  )
  .transform((url) => ({ origin: url.origin, secure: url.protocol === 'https:' }));
export type PublicUrl = z.infer<typeof PublicUrl>;

/** The key every stored token is sealed under: 32 random bytes, written in base64. */
const TokenKey = z
  .string()
  .transform((text) => Buffer.from(text, 'base64'))
  .refine((bytes) => bytes.length === 32, 'expected 32 random bytes in base64')
  .transform((bytes) => createSecretKey(bytes));

const Env = z.object({
  /** By default the service answers only on the loopback interface, which is also where plain http is allowed. */
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  ZEPHYR_PUBLIC_URL: PublicUrl.prefault('http://127.0.0.1:8787'),
  ZEPHYR_DB_PATH: z.string().min(1).default('data/zephyr.sqlite'),
  ZEPHYR_PUBLIC_REPOS: PublicRepos.prefault(DEFAULT_PUBLIC_REPOS),
  ZEPHYR_TOKEN_KEY: TokenKey,
  GITHUB_APP_CLIENT_ID: z.string().min(1),
  GITHUB_APP_CLIENT_SECRET: z.string().min(1),
});

export type Config = {
  readonly host: string;
  readonly port: number;
  readonly publicUrl: PublicUrl;
  readonly dbPath: string;
  readonly publicRepos: ReadonlyArray<RepoSlug>;
  readonly tokenKey: KeyObject;
  readonly githubApp: { readonly clientId: string; readonly clientSecret: string };
};

/**
 * An environment the service cannot start with. Each problem names one variable that is missing or
 * malformed and says what is wrong with it.
 */
export type UnusableEnvironment = {
  readonly environment: 'unusable';
  readonly problems: ReadonlyArray<string>;
};

/**
 * Reads the environment. Nothing can run on a guess at a secret, so a variable that is missing or
 * malformed is no configuration at all: the caller is told which, by name, and decides how to stop.
 */
export const readConfig = (environment: unknown): Result<Config, UnusableEnvironment> => {
  const parsed = Env.safeParse(environment);
  if (!parsed.success) {
    return fail({
      environment: 'unusable',
      problems: parsed.error.issues.map(
        (issue) => `${issue.path.map(String).join('.')}: ${issue.message}`,
      ),
    });
  }
  const env = parsed.data;
  return ok({
    host: env.HOST,
    port: env.PORT,
    publicUrl: env.ZEPHYR_PUBLIC_URL,
    dbPath: env.ZEPHYR_DB_PATH,
    publicRepos: env.ZEPHYR_PUBLIC_REPOS,
    tokenKey: env.ZEPHYR_TOKEN_KEY,
    githubApp: { clientId: env.GITHUB_APP_CLIENT_ID, clientSecret: env.GITHUB_APP_CLIENT_SECRET },
  });
};
