/**
 * Why an operation of the service has no answer. Most reasons are the API's own, and the caller is
 * told them as they are. One is not: GitHub answering in a way the service has no answer of its own
 * for. That one travels as a value like the rest, and the edge that writes the reply puts what GitHub
 * said in the log and tells the caller `internal`.
 *
 * @module
 */
import type { ApiError } from '@zephyr/shared';

/**
 * GitHub answered in a way the service did not expect: a status no caller has a meaning for, or a
 * refusal that points at the service's own configuration. `detail` is what GitHub said, for the log.
 */
export type UnexpectedReply = { readonly reason: 'unexpected_reply'; readonly detail: string };

export type Failure = ApiError | UnexpectedReply;
