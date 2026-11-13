import { must } from '@zephyr/shared';
import { el } from './dom.js';
import { readLocation, type Location } from './location.js';
import './style.css';
import {
  commitView,
  nowhereView,
  refView,
  repoView,
  reposView,
  savedView,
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
      return savedView(location.ownerId);
    case 'version':
      return versionView(location);
    case 'nowhere':
      return Promise.resolve(nowhereView());
  }
};

const root = must(document.querySelector('main'), 'index.html has a main element');

render(readLocation(window.location.search))
  .then((view) => root.replaceChildren(view))
  .catch((error: unknown) => {
    root.replaceChildren(
      el('p', [['role', 'alert']], ['This page failed to load. The browser console has the cause.']),
    );
    throw error;
  });
