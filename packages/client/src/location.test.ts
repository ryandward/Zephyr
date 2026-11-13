import { ConnectionId, none, RepoSlug, Sha, some, TreePath, VersionId } from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { href, readLocation, type Location } from './location.js';

const connectionId = ConnectionId.parse('public');
const repo = RepoSlug.parse({ owner: 'nf-core', name: 'rnaseq' });
const sha = Sha.parse('2d567ea66333df4e6b884ee4fafa0408b5061ae7');
const versionId = VersionId.parse('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01');
/** A path and a branch name with the characters a query string has to escape. */
const path = TreePath.parse('conf/test data/a+b&c=d#e.config');
const branch = { type: 'branch', name: 'feature/a+b&c=d#e' } as const;

const searchOf = (location: Location): string => new URL(href(location), 'http://zephyr').search;

describe('the address bar', () => {
  it('reads back every screen from the URL built for it', () => {
    const screens: ReadonlyArray<Location> = [
      { view: 'repos' },
      { view: 'repo', connectionId, repo },
      { view: 'ref', connectionId, repo, ref: branch, open: none },
      { view: 'ref', connectionId, repo, ref: { type: 'tag', name: '3.14.0' }, open: some(path) },
      { view: 'commit', connectionId, repo, ref: branch, sha, open: none },
      { view: 'commit', connectionId, repo, ref: branch, sha, open: some(path) },
      { view: 'saved' },
      { view: 'version', versionId, open: none },
      { view: 'version', versionId, open: some(path) },
    ];
    expect(screens.map((screen) => readLocation(searchOf(screen)))).toEqual(screens);
  });

  it('names no owner: an address that carries one shows the signed-in person the same screen', () => {
    // Links made before sign-in existed carried `owner`. The parameter is not read any more, so it
    // cannot choose whose versions a screen shows.
    expect(readLocation('?view=saved&owner=someone-else')).toEqual({ view: 'saved' });
    expect(readLocation(`?version=${versionId}&owner=someone-else`)).toEqual({
      view: 'version',
      versionId,
      open: none,
    });
  });

  it('reads what the picker form submits: a connection, a repo and one option value', () => {
    expect(readLocation('?connection=public&repo=nf-core%2Frnaseq&ref=tag%3A3.14.0')).toEqual({
      view: 'ref',
      connectionId,
      repo,
      ref: { type: 'tag', name: '3.14.0' },
      open: none,
    });
  });

  it('calls a query string that is no screen nowhere, instead of guessing a screen for it', () => {
    const strays = [
      '?repo=nf-core%2Frnaseq',
      '?connection=public&repo=nf-core',
      '?connection=public&repo=nf-core%2Frnaseq&ref=3.14.0',
      '?connection=public&repo=nf-core%2Frnaseq&ref=tag%3A3.14.0&sha=3.14.0',
      '?connection=public&repo=nf-core%2Frnaseq&ref=tag%3A3.14.0&path=..%2F..%2Fx',
      '?version=not-a-uuid',
      '?view=elsewhere',
    ];
    expect(strays.map(readLocation)).toEqual(strays.map(() => ({ view: 'nowhere' })));
  });
});
