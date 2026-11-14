/**
 * The credential a request to GitHub carries. The client asks for it before each request and adds
 * whatever headers come back, so no token is ever held by the code that talks to GitHub.
 *
 * @module
 */
import type { AccessToken } from './tokens.js';

/** One header a credential adds to a GitHub request. */
export type AuthHeader = readonly [name: string, value: string];

/**
 * The one interface every GitHub credential sits behind. The client calls it before each request and
 * adds whatever comes back, so the client itself never holds a token. A request made for a signed-in
 * person carries that person's user access token, and GitHub answers it with their permissions.
 */
export type Authorize = () => Promise<ReadonlyArray<AuthHeader>>;

const NO_HEADERS: ReadonlyArray<AuthHeader> = [];

/** Public repos need no credential. The live test reads them this way; the service itself never does. */
export const anonymous: Authorize = () => Promise.resolve(NO_HEADERS);

/** The credential of one signed-in person, for the requests of one call to the API. */
export const bearer = (accessToken: AccessToken): Authorize => {
  const headers: ReadonlyArray<AuthHeader> = [['authorization', `Bearer ${accessToken}`]];
  return () => Promise.resolve(headers);
};
