/**
 * The shell: it reads the environment, opens the database, wires the one connection that exists
 * today and starts listening. Every decision lives in the modules it calls.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ConnectionId } from '@zephyr/shared';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { publicConnection } from './connections.js';
import { openPipelineVersions } from './store/pipeline_versions.js';

const config = readConfig(process.env);
const now = (): Date => new Date();

mkdirSync(dirname(resolve(config.dbPath)), { recursive: true });

const app = createApp({
  connections: [
    publicConnection(
      {
        summary: { id: ConnectionId.parse('public'), label: 'Public repos, no credential' },
        repos: config.publicRepos,
      },
      { fetch, now },
    ),
  ],
  versions: openPipelineVersions(new DatabaseSync(config.dbPath)),
  now,
  clientDir: fileURLToPath(new URL('../../client/dist', import.meta.url)),
});

// No callback is passed to `listen`, so a port that is already taken is an unhandled `error` event
// and stops the process instead of leaving it running with nothing listening.
app.listen(config.port, config.host).once('listening', () => {
  console.log(`zephyr is listening on http://${config.host}:${config.port}`);
});
