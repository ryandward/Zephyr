/**
 * What GitHub hands a signed-in person's session. The two tokens are branded apart, so the one that
 * mints new tokens can never be sent where the one that reads repos belongs.
 *
 * @module
 */
import { z } from 'zod';

/** A user access token. It goes into the `authorization` header of an API request and nowhere else. */
export const AccessToken = z.string().min(1).brand<'AccessToken'>();
export type AccessToken = z.infer<typeof AccessToken>;

/** Trades for a new pair once. GitHub retires it, and the access token beside it, the moment it is used. */
export const RefreshToken = z.string().min(1).brand<'RefreshToken'>();
export type RefreshToken = z.infer<typeof RefreshToken>;

/** One grant from GitHub. Both expiries are epoch milliseconds on the service's own clock. */
export const Tokens = z.object({
  accessToken: AccessToken,
  accessExpiresAt: z.number().int(),
  refreshToken: RefreshToken,
  refreshExpiresAt: z.number().int(),
});
export type Tokens = z.infer<typeof Tokens>;
