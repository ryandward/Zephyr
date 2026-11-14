# Zephyr

**[Documentation](https://sturdy-chainsaw-zqz2zwl.pages.github.io/)**: this guide, with a page for
every module and every shape the API sends, built from the code on each push to `main`. It opens for
anyone who can read this repo.

Zephyr lets a person import their own code from GitHub so that it can be run later. They sign in with
GitHub, browse the repos they can reach, open a file, and save it at a pinned commit as a workflow, a
script or a notebook.

It reads GitHub through the REST API only, as the person who is signed in. It clones nothing and runs
nothing. What it produces is a list of saved versions, each one file of one repo at one commit SHA.

This is a standalone spike of that one step, and more or less an MVP of it. What it leaves for later
is listed [at the end](#what-it-does-not-do-yet).

## A walk through it

The GUI is unthemed on purpose. This slice exists to prove the flow against GitHub, so the stylesheet
only does layout: the links, buttons and inputs are the browser's defaults, and the only colour comes
from the syntax highlighter's own theme. The design comes once the flow is settled.

Every screenshot below is of a running instance, signed in through GitHub and reading
[nf-core/rnaseq](https://github.com/nf-core/rnaseq) live.

### 1. Sign in

A browser with no session gets one screen, whatever address it asked for. The link goes to GitHub's
own page, and Zephyr never sees a password.

![The sign-in screen](docs/screenshots/sign-in.png)

### 2. Pick a repo

A signed-in person has two lists. Public repos are a short list the operator configures, for
pipelines a person does not own. The second list is the repos their own accounts granted the GitHub
App, and it is empty until they install the App somewhere.

![The repo lists of a signed-in person](docs/screenshots/repos.png)

### 3. Pick a branch or tag

A repo lists its branches and tags. The one you pick is resolved to a commit SHA once, and every link
from there on carries the SHA.

![The branch and tag picker for nf-core/rnaseq](docs/screenshots/picker.png)

### 4. Open a file

At that commit you get the file tree and any file, read-only. Opening a file says what it is. A file
something can run offers to be saved as that, and the offer sits on the file it is about.

`main.nf` is Nextflow, and Nextflow is a workflow language, so it is offered as a workflow.

![main.nf at tag 3.28.0, offered as a Nextflow workflow](docs/screenshots/workflow.png)

`bin/deseq2_qc.r` is R, which an interpreter runs, so it is offered as a script.

![bin/deseq2_qc.r, offered as an R script](docs/screenshots/script.png)

`CITATIONS.md` is Markdown. Nothing runs it, so it is shown and offers nothing.

![CITATIONS.md, which is only shown](docs/screenshots/reading.png)

### 5. Come back to what you saved

Saved versions are listed for the person signed in: the repo, the file, what it was saved as, the
branch or tag it was saved from, and the commit it is pinned to.

![A person's saved versions](docs/screenshots/saved-list.png)

Opening one reads that same file at that same commit again, wherever the branch or tag points by
then.

![A saved version, opened](docs/screenshots/saved-version.png)

## What a saved version is

A saved version is a commit SHA and the path of one file at that commit. The commit fixes every byte
of the repo, and the path says which file of it runs.

- The branch or tag a person picked is stored beside it as a label and is never resolved again, so a
  tag that moves upstream cannot change a saved version.
- When a person saves, the service resolves the branch or tag one more time. If it has moved since
  the page was loaded, nothing is saved and the page says where it points now, so nobody saves a
  commit they did not see.
- A saved row is never changed. The table refuses an `UPDATE` from anywhere.
- One commit can be saved once for each file in it. Saving the same file of the same commit again
  returns the version that already exists.
- A saved version belongs to whoever was signed in. No request names an owner.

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

| Saved as | When                                                                               |
| -------- | ---------------------------------------------------------------------------------- |
| Workflow | Its language has a descriptor type: CWL, WDL, Nextflow (`NFL`), Snakemake (`SMK`). |
| Notebook | It is a Jupyter notebook.                                                          |
| Script   | Linguist lists an interpreter for its language: Python, R, Shell, Perl and others. |

Any other file is shown and cannot be saved. Linguist's list of interpreted languages is taken as it
is, so a C file counts as a script because Linguist lists `tcc` for C.

The service decides this, never the browser. A save names the file and nothing else about it, and the
service reads the file at that commit and classifies it again before it saves.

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
2. On the App's page, copy the Client ID and generate a client secret. The App's private key is a
   different credential, and Zephyr does not use it.
3. Copy `.env.example` to `.env` and fill in the Client ID, the client secret, and a key made with
   `openssl rand -base64 32`.
4. To browse private repos, install the App on the account or organization that owns them and pick
   the repos to grant. Public repos need no installation.

## Run it

Node 24 (see `.node-version`).

```sh
npm install
npm run build
npm start          # API and GUI on http://127.0.0.1:8787
```

For development, `npm run dev` rebuilds on change and serves the GUI on its own port:

```sh
npm run dev        # API on http://127.0.0.1:8787, GUI on http://localhost:5173
```

Set `ZEPHYR_PUBLIC_URL=http://localhost:5173` in `.env` for `npm run dev`, since that is then the
address in the browser.

## Test it

```sh
npm test           # offline, against recorded GitHub replies
npm run test:live  # the browsing flow against the real GitHub API
npm run typecheck
```

`npm test` needs no GitHub App and no network. It replays replies GitHub actually sent for
`seqeralabs/nf-canary`, saved byte for byte. Three kinds of reply are hand-written instead, and the
tests say so where they use them:

- GitHub's half of a login, because recording a real one would mean committing a real person's tokens.
- The list of granted repos, which has not yet met a live installation with repos in it.
- The scripts, notebooks and other workflow languages in `kinds.test.ts`, which nf-canary does not have.

`npm run test:live` reads the three default public repos with no credential. One run spends 30 of the
60 requests an hour GitHub allows an anonymous address.

## Build the documentation

```sh
npm run docs       # writes the site to _site
```

The site is this README as the guide, and a page for every module, written by
[TypeDoc](https://typedoc.org) from the comment at the top of each file and the comments on what the
file exports. The shapes the API sends are the pages of `@zephyr/shared`. Nothing is written for the
site alone, so it says what the code says. A warning fails the build: a type a page mentions and
does not show, or a link that goes nowhere.

TypeScript does not keep the name of a type read off a schema, so TypeDoc on its own writes a shape
out in full wherever a function or another shape mentions it. The build is therefore three steps:

1. TypeDoc reads the code and writes what it found to a model file (`typedoc.read.json`).
2. `packages/docs` names the shapes in that file. Wherever a type is written out and is spelled
   exactly like a shape the code declares under one name, the writing becomes that name, a link to
   the page that shows the shape.
3. TypeDoc draws the site from the named model (`typedoc.draw.json`).

So a function reads `Promise<Result<Account, ApiError>>` and a saved version reads `sha: Sha`. A
shape's own page is the one place it is written in full.

A push to `main` builds the same site in GitHub Actions and publishes it to GitHub Pages
(`.github/workflows/docs.yml`), and a pull request builds it as a check.

## Configuration

| Variable                   | Default                                                               | Meaning                                                                     |
| -------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `GITHUB_APP_CLIENT_ID`     | none, required                                                        | The Client ID of the GitHub App people sign in through.                     |
| `GITHUB_APP_CLIENT_SECRET` | none, required                                                        | A client secret of that App.                                                |
| `ZEPHYR_TOKEN_KEY`         | none, required                                                        | 32 random bytes in base64. Every stored GitHub token is sealed under it.    |
| `ZEPHYR_PUBLIC_URL`        | `http://127.0.0.1:8787`                                               | The address people type. Plain http is accepted on a loopback address only. |
| `HOST`                     | `127.0.0.1`                                                           | Interface to listen on.                                                     |
| `PORT`                     | `8787`                                                                | Port to listen on.                                                          |
| `ZEPHYR_DB_PATH`           | `data/zephyr.sqlite`                                                  | SQLite file that holds saved versions, sessions and sealed tokens.          |
| `ZEPHYR_PUBLIC_REPOS`      | `epi2me-labs/wf-clone-validation,seqeralabs/nf-canary,nf-core/rnaseq` | The public repos listed for everyone.                                       |

`npm start` and `npm run dev` read `.env` when it exists. The service stops at startup, naming the
variable, when a required one is missing or malformed.

## API

Every path in the first table starts with `/api` and needs a session. Errors come back as
`{ "error": { "reason": ... } }`, and a request with no session gets `401` with `unauthenticated`.

| Method and path                                                             | Answers                                               |
| --------------------------------------------------------------------------- | ----------------------------------------------------- |
| `GET /session`                                                              | Who is signed in.                                     |
| `GET /connections`                                                          | The connections the signed-in person has.             |
| `GET /connections/:connectionId/repos`                                      | The repos a connection lists.                         |
| `GET /connections/:connectionId/repos/:owner/:name/refs`                    | Branches and tags, each with the commit it points at. |
| `GET /connections/:connectionId/repos/:owner/:name/resolve?type=&name=`     | The commit SHA a branch or tag points at right now.   |
| `GET /connections/:connectionId/repos/:owner/:name/commits/:sha/tree`       | The whole file tree at a commit.                      |
| `GET /connections/:connectionId/repos/:owner/:name/commits/:sha/file?path=` | One file at a commit, as text, with what the file is. |
| `GET /pipeline-versions`                                                    | The signed-in person's saved versions.                |
| `POST /pipeline-versions`                                                   | Saves `{ connectionId, repo, ref, sha, entry }`.      |
| `GET /pipeline-versions/:versionId`                                         | One of their saved versions.                          |

A person has two connections. `public` lists the repos in `ZEPHYR_PUBLIC_REPOS` and reads no others.
`github` lists the repos their accounts granted the GitHub App, and GitHub is its only gate: the list
is the one GitHub computes from the person's token, and a repo they cannot read answers `404`.

A save names the file, `entry`, and sends the SHA the caller was looking at together with the ref it
came from. When the ref no longer resolves to that SHA, the answer is `409` with `ref_moved` and the
SHA the ref points at now. When nothing runs the file, the answer is `422` with `not_importable`.

Three more routes sit outside `/api`, and a browser visits them directly:

| Method and path             | Does                                                                 |
| --------------------------- | -------------------------------------------------------------------- |
| `GET /auth/github`          | Sends the browser to GitHub's page to grant access.                  |
| `GET /auth/github/callback` | Where GitHub sends it back. Starts the session and redirects to `/`. |
| `POST /auth/logout`         | Ends the session and redirects to `/`.                               |

## How signing in works

A person proves who they are to GitHub and never to Zephyr. The sign-in link sends them to GitHub's
own page with a random `state` and a PKCE challenge. GitHub sends them back with a code, and the
service trades that code, with its client secret and the PKCE verifier, for a user access token and a
refresh token. It then asks GitHub whose token that is. The answer, GitHub's numeric id for the
person, is the owner every saved version is filed under.

The browser never holds a token. It holds an opaque session id, good for 30 days, in a cookie that is
`HttpOnly` and `SameSite=Lax`, and `Secure` under the `__Host-` prefix whenever the service is on
https. A write also has to carry the service's own `Origin`.

The tokens live in `packages/server/src/store/accounts.ts` and nowhere else. Each one is sealed with
AES-256-GCM under `ZEPHYR_TOKEN_KEY` and bound to its owner and its column, so a sealed token copied
into another row cannot be opened, and a session is stored as the SHA-256 of its id. A copy of the
database holds nothing GitHub or the service would accept. None of it is a system of record either:
signing in again replaces every token, and a saved version needs none.

Every GitHub request for a signed-in person carries that person's own token. GitHub answers with
their permissions intersected with what the App was granted, and bills their own rate limit of 5,000
requests an hour.

An access token lasts 8 hours. A request that finds it within five minutes of expiry trades the
refresh token for a new pair first. GitHub retires a refresh token the moment it is used, so every
request for the same person waits on that one exchange. What comes back is applied only to the
credentials the exchange started from, so a sign-in or a sign-out made while GitHub was answering is
left as it is. When GitHub refuses the refresh token of credentials nobody has replaced, that grant
is gone, and the person's tokens and every session of theirs are deleted with it.

## What the browser keeps

The browser may keep a copy of a repo list, a tree or a file, and it asks before using its copy, every
time. The service answers that question the way it answers a first request: it asks GitHub, as the
person signed in, and builds the reply. When that reply is byte for byte the one the browser holds,
the answer is a `304` with no body.

So a copy saves a download and never stands in for GitHub's answer. A person whose access was
withdrawn gets GitHub's refusal, and a build of the service that reads a file differently sends its
own reply. The cost is that every tree and every file a person opens is a request to GitHub on their
rate limit.

## Layout

- `packages/shared`: the API's schemas and types, used by the server and the GUI alike.
- `packages/server`: the JSON API. Each of these is the only place its job is done:
  - `src/github` talks to GitHub.
  - `src/store` touches the database.
  - `src/auth.ts` decides who a request is from.
  - `src/linguist.ts` decides what a file is.
- `packages/client`: a thin GUI over the API. Vanilla TypeScript, plain HTML, no framework.
- `packages/docs`: the step of the documentation build that names shapes. It reads and writes
  TypeDoc's model as a file and touches nothing of TypeDoc's while it runs.

## What it does not do yet

- **Run anything.** A saved version records what to run and at which commit. Nothing executes it.
- **Say what a run will need.** The standards have places for this that Zephyr does not read yet: a
  repo's own `.dockstore.yml`, the registry's test parameter files and containerfile, and what a
  GA4GH Workflow Execution Service request carries.
- **Other code hosts.** GitHub is the only one. An owner is already keyed by provider and id, so a
  second host would arrive as a second kind of connection.
- **More than one process.** The token refresh is shared within one process. Running several
  instances against one database needs that exchange moved behind a lock in the database first.
- **A design.** The GUI has layout and nothing else.

Three paths have not yet met live GitHub. The granted-repo list has only been seen empty, and neither
a token refresh nor a revoked grant has happened outside the tests.
