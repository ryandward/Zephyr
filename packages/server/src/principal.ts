/**
 * Who a request is from, once its session has been checked. The owner id is the provider's name and
 * the provider's own id for the person, which never changes; the login is what GitHub called them
 * when they signed in, kept for display.
 *
 * @module
 */
import { Account, OwnerId } from '@zephyr/shared';
import { z } from 'zod';

export const Principal = z.object({ ownerId: OwnerId, login: Account.shape.login });
export type Principal = z.infer<typeof Principal>;
