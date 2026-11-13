/** One header a credential adds to a GitHub request. */
export type AuthHeader = readonly [name: string, value: string];

/**
 * The one interface every GitHub credential sits behind. The client calls it before each request and
 * adds whatever comes back, so nothing else in the service ever holds a token. A GitHub App
 * installation will implement it by minting a short-lived installation token, caching it until it is
 * about to expire, and returning it as a bearer `authorization` header.
 */
export type Authorize = () => Promise<ReadonlyArray<AuthHeader>>;

const NO_HEADERS: ReadonlyArray<AuthHeader> = [];

/** Public repos need no credential, so the anonymous connection adds no header. */
export const anonymous: Authorize = () => Promise.resolve(NO_HEADERS);
