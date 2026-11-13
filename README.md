# Zephyr

Zephyr lets a customer connect a GitHub account, read the code in their repos, and save a repo at a
pinned commit as a pipeline version. It reads GitHub through the REST API only. It clones nothing and
runs nothing.

A saved pipeline version is a commit SHA. The branch or tag a person picked is stored beside it as a
label and is never resolved again, so a tag that moves upstream cannot change a saved version.

## What it looks like

The GUI is unthemed on purpose. This slice exists to prove the flow against GitHub, so the stylesheet
only does layout: the links, buttons and inputs are the browser's defaults, and the only colour comes
from the syntax highlighter's own theme. The design comes once the flow is settled.

These screenshots follow one repo, `seqeralabs/nf-canary`, from the repo list to a saved version.

A connection lists the repos it can see.

![The repo list of the connection that uses no credential](docs/screenshots/repos.png)

A repo lists its branches and tags, and the one you pick is resolved to a commit.

![The branch or tag picker for seqeralabs/nf-canary](docs/screenshots/picker.png)

At that commit you get the file tree, the four pipeline files Zephyr looks for, and any file read-only.
The button saves the repo at this commit as a pipeline version.

![The file tree and main.nf at tag v0.3.0](docs/screenshots/commit.png)

Saved versions are listed per owner, each with the commit it is pinned to.

![One owner's saved pipeline versions](docs/screenshots/saved-list.png)

Opening a saved version reads that same commit again, wherever the tag points by then.

![A saved version with nextflow.config open](docs/screenshots/saved-version-file.png)

## Run it

Node 24 (see `.node-version`).

```sh
npm install
npm run dev        # API on http://127.0.0.1:8787, GUI on http://localhost:5173
```

or build once and let the service serve the GUI itself:

```sh
npm run build
npm start          # API and GUI on http://127.0.0.1:8787
```

## Test it

```sh
npm test           # replays GitHub replies recorded from seqeralabs/nf-canary; no network
npm run test:live  # the same flow against the real GitHub API for the three default repos
npm run typecheck
```

`npm run test:live` uses no credential, and one run spends about 27 of the 60 requests an hour GitHub
allows an anonymous address.

## Configuration

| Variable              | Default                                                                  | Meaning                                              |
| --------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| `HOST`                | `127.0.0.1`                                                              | Interface to listen on. The API has no login.        |
| `PORT`                | `8787`                                                                   | Port to listen on.                                   |
| `ZEPHYR_DB_PATH`      | `data/zephyr.sqlite`                                                     | SQLite file that holds saved pipeline versions.      |
| `ZEPHYR_PUBLIC_REPOS` | `epi2me-labs/wf-clone-validation,seqeralabs/nf-canary,nf-core/rnaseq`    | The repos the anonymous connection can see.          |

## Layout

- `packages/shared`: the API's schemas and types, used by the server and the GUI alike.
- `packages/server`: the JSON API. `src/github` is the only code that talks to GitHub,
  `src/store` is the only code that touches the database.
- `packages/client`: a thin GUI over the API. Vanilla TypeScript, plain HTML, no framework.

## API

Every path below starts with `/api`. Errors come back as `{ "error": { "reason": ... } }`.

| Method and path                                                             | Answers                                                    |
| --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `GET /connections`                                                          | The connections the service has.                           |
| `GET /connections/:connectionId/repos`                                      | The repos a connection can see.                            |
| `GET /connections/:connectionId/repos/:owner/:name/refs`                    | Branches and tags, each with the commit it points at.      |
| `GET /connections/:connectionId/repos/:owner/:name/resolve?type=&name=`     | The commit SHA a branch or tag points at right now.        |
| `GET /connections/:connectionId/repos/:owner/:name/commits/:sha/tree`       | The whole file tree at a commit, with the pipeline flags.  |
| `GET /connections/:connectionId/repos/:owner/:name/commits/:sha/file?path=` | One file at a commit, as text.                             |
| `GET /owners/:ownerId/pipeline-versions`                                    | An owner's saved versions.                                 |
| `POST /owners/:ownerId/pipeline-versions`                                   | Saves `{ connectionId, repo, ref, sha }` as a version.     |
| `GET /owners/:ownerId/pipeline-versions/:versionId`                         | One saved version.                                         |

`:ownerId` is opaque: the service stores it and filters by it and never interprets it.

A save sends the SHA the caller was looking at together with the ref it came from. The service saves
only when that ref still resolves to that SHA; otherwise it answers `409` with `ref_moved` and the SHA
the ref points at now.

## Authentication

Every GitHub request gets its credential from one function type, `Authorize`, in
`packages/server/src/github/authorize.ts`. Today the only implementation is `anonymous`, which reads
public repos with no token. A GitHub App installation is a second implementation of the same type plus
a second kind of connection in `packages/server/src/connections.ts`.
