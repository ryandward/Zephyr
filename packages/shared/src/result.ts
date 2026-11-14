/**
 * The one shape every fallible function in Zephyr returns. A failure a caller acts on comes back as a
 * value with a named reason; a failure nobody handles is thrown and reaches the process.
 *
 * @module
 */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

export const fail = <E>(error: E): Result<never, E> => ({ ok: false, error });

/** Reads a result by naming what happens on each side, so no caller tests one side and forgets the other. */
export const fold = <T, E, R>(
  result: Result<T, E>,
  onFail: (error: E) => R,
  onOk: (value: T) => R,
): R => {
  switch (result.ok) {
    case true:
      return onOk(result.value);
    case false:
      return onFail(result.error);
  }
};

/** Turns many results into one: every value when all succeeded, otherwise the first failure. */
export const collect = <T, E>(results: ReadonlyArray<Result<T, E>>): Result<ReadonlyArray<T>, E> =>
  results.reduce<Result<ReadonlyArray<T>, E>>(
    (all, one) => (!all.ok ? all : !one.ok ? one : ok(all.value.concat([one.value]))),
    ok([]),
  );

/**
 * Converts a library's nullable result when our own inputs can produce the absence. The caller names
 * the reason, so two different absences never end in one case.
 */
export const orFail = <A, E>(a: A, error: E): Result<NonNullable<A>, E> =>
  a === undefined || a === null ? fail(error) : ok(a);

/** Converts a library's nullable result when our own inputs cannot produce the absence. Reaching the throw is a bug. */
export const must = <A>(a: A, what: string): NonNullable<A> => {
  if (a === undefined || a === null) throw new Error(what);
  return a;
};

/**
 * A value that is present or absent for exactly one reason, decided where the value enters. Unlike
 * `T | undefined`, it survives nesting and cannot be read without saying what absence means there.
 */
export type Option<T> =
  | { readonly some: true; readonly value: T }
  | { readonly some: false };

export const some = <T>(value: T): Option<T> => ({ some: true, value });

export const none: Option<never> = { some: false };

export const foldOption = <T, R>(option: Option<T>, onNone: () => R, onSome: (value: T) => R): R => {
  switch (option.some) {
    case true:
      return onSome(option.value);
    case false:
      return onNone();
  }
};
