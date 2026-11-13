import { must } from '@zephyr/shared';
import { whoAmI } from './api.js';
import { el } from './dom.js';
import { readLocation, type Location } from './location.js';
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

const root = must(document.querySelector('main'), 'index.html has a main element');
const account = must(document.querySelector('#account'), 'index.html has an account element');

/** Every screen belongs to someone, so the page first asks who is signed in and shows nothing else until it knows. */
const page = async (): Promise<Node> => {
  const me = await whoAmI();
  if (!me.ok) return signedOutView(me.error);
  account.replaceChildren(accountBar(me.value));
  return render(readLocation(window.location.search));
};

page()
  .then((view) => root.replaceChildren(view))
  .catch((error: unknown) => {
    root.replaceChildren(
      el('p', [['role', 'alert']], ['This page failed to load. The browser console has the cause.']),
    );
    throw error;
  });
