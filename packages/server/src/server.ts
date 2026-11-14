/**
 * The shell: it reads the environment, opens the database, wires the GitHub App's login to the
 * store that keeps its tokens, and starts listening. Every decision lives in the modules it calls.
 *
 * @module
 */
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { fold } from '@zephyr/shared';
import { createApp } from './app.js';
import { readConfig, type Config, type UnusableEnvironment } from './config.js';
import { connectionsFor } from './connections.js';
import { githubFor } from './github/client.js';
import { githubLogin } from './github/login.js';
import { sealerOf } from './seal.js';
import { openAccounts } from './store/accounts.js';
import { openPipelineVersions } from './store/pipeline_versions.js';

const now = (): Date => new Date();

/** Serves until the socket closes, which is how the service's life ends when nothing has gone wrong. */
const serve = async (config: Config): Promise<void> => {
  mkdirSync(dirname(resolve(config.dbPath)), { recursive: true });
  const db = new DatabaseSync(config.dbPath);

  const login = githubLogin({
    fetch,
    now,
    clientId: config.githubApp.clientId,
    clientSecret: config.githubApp.clientSecret,
    redirectUri: `${config.publicUrl.origin}/auth/github/callback`,
  });
  const accounts = openAccounts(db, {
    sealer: sealerOf(config.tokenKey),
    refresh: login.refresh,
    now,
  });

  const githubAs = githubFor({ fetch, now });

  const app = createApp({
    auth: {
      login,
      accounts,
      viewer: (accessToken) => githubAs(accessToken).viewer(),
      publicUrl: config.publicUrl,
    },
    connections: connectionsFor({
      accessToken: accounts.accessToken,
      githubAs,
      publicRepos: config.publicRepos,
    }),
    versions: openPipelineVersions(db),
    now,
    clientDir: fileURLToPath(new URL('../../client/dist', import.meta.url)),
  });

  // No callback is passed to `listen`, so a port that is already taken is an `error` event. Waiting
  // for the socket to close turns that event into a rejection nothing here handles, which stops the
  // process instead of leaving it running with nothing listening.
  const server = app.listen(config.port, config.host).once('listening', () => {
    console.log(`zephyr is listening on http://${config.host}:${config.port}`);
  });
  await once(server, 'close');
};

/** Says which variables are wrong, with the file that says what belongs in each, and starts nothing. */
const refuse = async (unusable: UnusableEnvironment): Promise<number> => {
  console.error(
    `Zephyr cannot start with this environment. ${unusable.problems.join('; ')}. See .env.example.`,
  );
  return 1;
};

const serveUntilClosed = async (config: Config): Promise<number> => {
  await serve(config);
  return 0;
};

// The process ends with the status of whichever of the two happened.
process.exit(await fold(readConfig(process.env), refuse, serveUntilClosed));
