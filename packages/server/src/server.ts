/**
 * The shell: it reads the environment, opens the database, wires the GitHub App's login to the
 * store that keeps its tokens, and starts listening. Every decision lives in the modules it calls.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { connectionsFor } from './connections.js';
import { githubFor } from './github/client.js';
import { githubLogin } from './github/login.js';
import { sealerOf } from './seal.js';
import { openAccounts } from './store/accounts.js';
import { openPipelineVersions } from './store/pipeline_versions.js';

const config = readConfig(process.env);
const now = (): Date => new Date();

mkdirSync(dirname(resolve(config.dbPath)), { recursive: true });
const db = new DatabaseSync(config.dbPath);

const login = githubLogin({
  fetch,
  now,
  clientId: config.githubApp.clientId,
  clientSecret: config.githubApp.clientSecret,
  redirectUri: `${config.publicUrl.origin}/auth/github/callback`,
});
const accounts = openAccounts(db, { sealer: sealerOf(config.tokenKey), refresh: login.refresh, now });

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

// No callback is passed to `listen`, so a port that is already taken is an unhandled `error` event
// and stops the process instead of leaving it running with nothing listening.
app.listen(config.port, config.host).once('listening', () => {
  console.log(`zephyr is listening on http://${config.host}:${config.port}`);
});
