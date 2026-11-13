/**
 * The process environment, read once at startup. This schema is the only place a missing variable
 * gets its default.
 */
import { RepoSlugText, type RepoSlug } from '@zephyr/shared';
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

const Env = z.object({
  /** The API has no login, so by default it answers only on the loopback interface. */
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  ZEPHYR_DB_PATH: z.string().min(1).default('data/zephyr.sqlite'),
  ZEPHYR_PUBLIC_REPOS: PublicRepos.prefault(DEFAULT_PUBLIC_REPOS),
});

export type Config = {
  readonly host: string;
  readonly port: number;
  readonly dbPath: string;
  readonly publicRepos: ReadonlyArray<RepoSlug>;
};

export const readConfig = (environment: unknown): Config => {
  const env = Env.parse(environment);
  return {
    host: env.HOST,
    port: env.PORT,
    dbPath: env.ZEPHYR_DB_PATH,
    publicRepos: env.ZEPHYR_PUBLIC_REPOS,
  };
};
