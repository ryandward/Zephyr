# Zephyr

Zephyr lets a person sign in with GitHub, read the code in the repos they can reach, and save a file
of a repo at a pinned commit as something to run later: a workflow, a script or a notebook. It reads
GitHub through the REST API only, as the person who is signed in. It clones nothing and runs nothing.

A saved version is a commit SHA and the path of one file at that commit. The branch or tag a person
picked is stored beside it as a label and is never resolved again, so a tag that moves upstream cannot
change a saved version.

## What it looks like

The GUI is unthemed on purpose. This slice exists to prove the flow against GitHub, so the stylesheet
only does layout: the links, buttons and inputs are the browser's defaults, and the only colour comes
from the syntax highlighter's own theme. The design comes once the flow is settled.

A browser with no session gets one screen, whatever address it asked for.

![The sign-in screen](docs/screenshots/sign-in.png)

The screenshots below follow one repo, `seqeralabs/nf-canary`, from the repo list to a saved version.
They were taken over the recorded GitHub replies the tests use, signed in as a made-up `octocat` who
has installed the App nowhere. `bin/qc.py` is not in nf-canary; it was added for the screenshot, to
show a script.

Each connection lists the repos it can see.

![The repo lists of a signed-in person's two connections](docs/screenshots/repos.png)

A repo lists its branches and tags, and the one you pick is resolved to a commit.

![The branch or tag picker for seqeralabs/nf-canary](docs/screenshots/picker.png)

At that commit you get the file tree and any file read-only. Clicking a file says what it is, and a
file something can run offers to be saved as that.

![main.nf at tag v0.3.0, offered as a Nextflow workflow](docs/screenshots/commit.png)

A script is offered as a script. A file nothing runs, a README or a table of data, is only shown.

![bin/qc.py, offered as a Python script](docs/screenshots/script.png)

Saved versions are listed for the person signed in, each with its file, what it was saved as, and
the commit it is pinned to. One commit can be saved as many times as it has files to run.

![A person's saved versions](docs/screenshots/saved-list.png)

Opening a saved version reads that same file at that same commit, wherever the tag points by then.

![A saved version with main.nf open](docs/screenshots/saved-version-file.png)

## Set it up

Zephyr signs people in through a GitHub App, so it needs one before it can start.

1. Register a GitHub App (your account or organization, then Settings, Developer settings, GitHub
   Apps, New GitHub App).
   - Callback URL: `http://127.0.0.1:8787/auth/github/callback`. Add
     `http://localhost:5173/auth/github/callback` as a second one if you will use `npm run dev`.
   - Leave "Expire user authorization tokens" on. Zephyr refuses a token it cannot rotate.
   - Leave "Request user authorization (OAuth) during installation" off, and turn the webhook off.
     Zephyr uses neither.
   - Repository permissions: Contents, read-only. GitHub adds Metadata, read-only, by itself.
2. On the App's page, copy the Client ID and generate a client secret.
3. Copy `.env.example` to `.env` and fill in the Client ID, the client secret, and a key made with
   `openssl rand -base64 32`.
4. To browse private repos, install the App on the account or organization that owns them and pick
   the repos to grant. Public repos need no installation.

## Run it

Node 24 (see `.node-version`).

```sh
npm install
npm run dev        # API on http://127.0.0.1:8787, GUI on http://localhost:5173
```

`npm run dev` serves the GUI on its own port, so set `ZEPHYR_PUBLIC_URL=http://localhost:5173` in
`.env` for it. Or build once and let the service serve the GUI itself, which is what the default
`ZEPHYR_PUBLIC_URL` expects:

```sh
npm run build
npm start          # API and GUI on http://127.0.0.1:8787
```

## Test it

```sh
npm test           # replays GitHub replies recorded from seqeralabs/nf-canary; no network
npm run test:live  # the browsing flow against the real GitHub API for the three default repos
npm run typecheck
```

`npm test` needs no GitHub App. GitHub's half of a login is hand-written from its documented replies,
because recording a real one would mean committing a real person's tokens. The replies for the granted
repo list are hand-written for the same reason, and have not yet met a live installation.

`npm run test:live` uses no credential, and one run spends about 27 of the 60 requests an hour GitHub
allows an anonymous address.

## Configuration

| Variable                   | Default                                                               | Meaning                                                                    |
| -------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `GITHUB_APP_CLIENT_ID`     | none, required                                                        | The Client ID of the GitHub App people sign in through.                    |
| `GITHUB_APP_CLIENT_SECRET` | none, required                                                        | A client secret of that App.                                               |
| `ZEPHYR_TOKEN_KEY`         | none, required                                                        | 32 random bytes in base64. Every stored GitHub token is sealed under it.   |
| `ZEPHYR_PUBLIC_URL`        | `http://127.0.0.1:8787`                                               | The address people type. Plain http is accepted on a loopback address only. |
| `HOST`                     | `127.0.0.1`                                                           | Interface to listen on.                                                    |
| `PORT`                     | `8787`                                                                | Port to listen on.                                                         |
| `ZEPHYR_DB_PATH`           | `data/zephyr.sqlite`                                                  | SQLite file that holds saved versions, sessions and sealed tokens.         |
| `ZEPHYR_PUBLIC_REPOS`      | `epi2me-labs/wf-clone-validation,seqeralabs/nf-canary,nf-core/rnaseq` | The public repos listed for everyone.                                      |

`npm start` and `npm run dev` read `.env` when it exists. The service stops at startup, naming the
variable, when a required one is missing or malformed.

## Layout

- `packages/shared`: the API's schemas and types, used by the server and the GUI alike.
- `packages/server`: the JSON API. `src/github` is the only code that talks to GitHub, `src/store` is
  the only code that touches the database, `src/auth.ts` is the only place a request's identity is
  decided, and `src/linguist.ts` is the only place a file's kind is decided.
- `packages/client`: a thin GUI over the API. Vanilla TypeScript, plain HTML, no framework.

## API

Every path below starts with `/api` and needs a session. Errors come back as
`{ "error": { "reason": ... } }`, and a request with no session gets `401` with `unauthenticated`.

| Method and path                                                             | Answers                                                    |
| --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `GET /session`                                                              | Who is signed in.                                          |
| `GET /connections`                                                          | The connections the signed-in person has.                  |
| `GET /connections/:connectionId/repos`                                      | The repos a connection lists.                              |
| `GET /connections/:connectionId/repos/:owner/:name/refs`                    | Branches and tags, each with the commit it points at.      |
| `GET /connections/:connectionId/repos/:owner/:name/resolve?type=&name=`     | The commit SHA a branch or tag points at right now.        |
| `GET /connections/:connectionId/repos/:owner/:name/commits/:sha/tree`       | The whole file tree at a commit, with the pipeline flags.  |
| `GET /connections/:connectionId/repos/:owner/:name/commits/:sha/file?path=` | One file at a commit, as text, with what the file is.      |
| `GET /pipeline-versions`                                                    | The signed-in person's saved versions.                     |
| `POST /pipeline-versions`                                                   | Saves `{ connectionId, repo, ref, sha, entry }`.           |
| `GET /pipeline-versions/:versionId`                                         | One of their saved versions.                               |

No path or body names an owner. A saved version belongs to whoever the session says is calling, so
there is no owner id for a caller to get wrong or to borrow.

A person has two connections. `public` lists the repos in `ZEPHYR_PUBLIC_REPOS` and reads no others.
`github` lists the repos their accounts granted the GitHub App, and GitHub is its only gate: the list
is the one GitHub computes from the person's token, and a repo they cannot read answers `404`.

A save names the file to save, `entry`, and sends the SHA the caller was looking at together with the
ref it came from. The service saves only when that ref still resolves to that SHA; otherwise it
answers `409` with `ref_moved` and the SHA the ref points at now. It then reads the entry file at that
SHA and decides what it is for itself. A request cannot say what a file is, and a file nothing runs
answers `422` with `not_importable`.

## What a file is

Zephyr keeps no list of file names or extensions. Two existing standards decide what a file is, and
`packages/server/src/linguist.ts` is the join between them.

[GitHub Linguist](https://github.com/github-linguist/linguist) names the file's language from its
name, its shebang line and its text, the way GitHub does for every repo. It runs here through
[`linguist-js`](https://www.npmjs.com/package/linguist-js), offline, and the record for each language
comes from [`linguist-languages`](https://www.npmjs.com/package/linguist-languages). A script with no
extension is recognized by its shebang line, and a `Snakefile` is told apart from Python.

The [GA4GH Tool Registry Service](https://www.ga4gh.org/product/tool-registry-service-trs/) says which
languages are workflows, by its descriptor types. A file can be saved as one of three things:

| Saved as | When                                                                              |
| -------- | --------------------------------------------------------------------------------- |
| Workflow | Its language has a descriptor type: CWL, WDL, Nextflow (`NFL`), Snakemake (`SMK`). |
| Notebook | It is a Jupyter notebook.                                                         |
| Script   | Linguist lists an interpreter for its language: Python, R, Shell, Perl and others. |

Any other file is shown and cannot be saved. Linguist's list of interpreted languages is taken as it
is, so a C file counts as a script because Linguist lists `tcc` for C.

The standards say more than this slice uses. A repo can declare its own workflows in a
`.dockstore.yml`, the registry also has a place for test parameter files and a containerfile, and a
run needs what a GA4GH Workflow Execution Service request carries. None of that is read yet: Zephyr
says what a clicked file is, and nothing yet about what running it will need.

Three more routes sit outside `/api`, and a browser visits them directly:

| Method and path             | Does                                                                    |
| --------------------------- | ----------------------------------------------------------------------- |
| `GET /auth/github`          | Sends the browser to GitHub's page to grant access.                     |
| `GET /auth/github/callback` | Where GitHub sends it back. Starts the session and redirects to `/`.    |
| `POST /auth/logout`         | Ends the session and redirects to `/`.                                  |

## Authentication

A person proves who they are to GitHub and never to Zephyr. The sign-in link sends them to GitHub's
own page with a random `state` and a PKCE challenge; GitHub sends them back with a code; and the
service trades that code, with its client secret and the PKCE verifier, for a user access token and a
refresh token. It then asks GitHub whose token that is, and that answer, GitHub's numeric id for the
person, is the owner every saved version is filed under.

The browser never holds a token. It holds an opaque session id in a cookie that is `HttpOnly` and
`SameSite=Lax`, and `Secure` under the `__Host-` prefix whenever the service is on https. A write also
has to carry the service's own `Origin`.

The tokens live in `packages/server/src/store/accounts.ts` and nowhere else. Each one is sealed with
AES-256-GCM under `ZEPHYR_TOKEN_KEY` and bound to its owner and its column, so a sealed token copied
into another row cannot be opened, and a session is stored as the SHA-256 of its id. A copy of the
database holds nothing GitHub or the service would accept. None of it is a system of record either:
signing in again replaces every token, and a saved version is a SHA that needs none.

Every GitHub request for a signed-in person carries that person's own token, through the one function
type `Authorize` in `packages/server/src/github/authorize.ts`. GitHub answers with their permissions
intersected with what the App was granted, and bills their rate limit of 5,000 requests an hour, where
an anonymous server shared 60. An access token lasts 8 hours. A request that finds it within five
minutes of expiry trades the refresh token for a new pair first, and since GitHub retires a refresh
token the moment it is used, every request for the same person waits on that one exchange.

When GitHub refuses the refresh token, the grant is gone, and the person's tokens and every session of
theirs are deleted with it. The single-flight refresh is per process: running more than one instance
of the service against one database needs that exchange moved behind a lock in the database first.
