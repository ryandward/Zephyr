/**
 * The page's entry. It builds the frame every screen sits in, asks who is signed in, and draws the
 * screen the address names, or the sign-in screen for a browser with no session.
 *
 * @module
 */
import { whoAmI } from './api.js';
import { el, link } from './dom.js';
import { href, readLocation, type Location } from './location.js';
import './style.css';
import {
  accountBar,
  commitView,
  nowhereView,
  refView,
  repoView,
  reposView,
  savedView,
  signedOutView,
  versionView,
} from './views.js';

const render = (location: Location): Promise<Node> => {
  switch (location.view) {
    case 'repos':
      return reposView();
    case 'repo':
      return repoView(location);
    case 'ref':
      return refView(location);
    case 'commit':
      return commitView(location);
    case 'saved':
      return savedView();
    case 'version':
      return versionView(location);
    case 'nowhere':
      return Promise.resolve(nowhereView());
  }
};

/**
 * The page's frame. It is built here, and not written into `index.html`, so this script holds the two
 * elements it goes on to fill: who is signed in, and the screen.
 */
const account = el('div', [['id', 'account']], []);
const screen = el('main', [], [el('p', [], ['Loading...'])]);

document.body.append(
  el(
    'header',
    [],
    [
      el('h1', [], [link(href({ view: 'repos' }), ['Zephyr'])]),
      el(
        'nav',
        [['aria-label', 'Sections']],
        [
          link(href({ view: 'repos' }), ['Repos']),
          link(href({ view: 'saved' }), ['Saved versions']),
        ],
      ),
      account,
    ],
  ),
  screen,
);

/** Every screen belongs to someone, so the page first asks who is signed in and shows nothing else until it knows. */
const page = async (): Promise<Node> => {
  const me = await whoAmI();
  if (!me.ok) return signedOutView(me.error);
  account.replaceChildren(accountBar(me.value));
  return render(readLocation(window.location.search));
};

page()
  .then((view) => screen.replaceChildren(view))
  .catch((error: unknown) => {
    screen.replaceChildren(
      el('p', [['role', 'alert']], ['This page failed to load. The browser console has the cause.']),
    );
    throw error;
  });
