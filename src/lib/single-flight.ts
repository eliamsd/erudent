import { useCallback, useRef, useState } from "react";

/**
 * Single-flight: while a call is in flight, repeat calls get the same promise and don't call fn again.
 * Once it settles (resolve or reject), the next call runs fn again. No queueing, debounce or retry.
 */
export function singleFlight<A extends unknown[], R>(
  fn: (...args: A) => R | Promise<R>,
): { run: (...args: A) => Promise<R>; isBusy: () => boolean } {
  let inFlight: Promise<R> | null = null;

  function run(...args: A): Promise<R> {
    if (inFlight) return inFlight;
    let p: Promise<R>;
    try {
      p = Promise.resolve(fn(...args));
    } catch (e) {
      p = Promise.reject(e);
    }
    const tracked = p.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  }

  return { run, isBusy: () => inFlight !== null };
}

/**
 * The hook form for buttons: the guard lives in a ref, so a same-tick double tap is blocked before
 * React re-renders; `busy` mirrors it into state for aria-busy. run always calls the latest fn.
 */
export function useSingleFlight<A extends unknown[], R>(
  fn: (...args: A) => R | Promise<R>,
): { run: (...args: A) => Promise<R>; busy: boolean } {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const inFlight = useRef<Promise<R> | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback((...args: A): Promise<R> => {
    if (inFlight.current) return inFlight.current;
    let p: Promise<R>;
    try {
      p = Promise.resolve(fnRef.current(...args));
    } catch (e) {
      p = Promise.reject(e);
    }
    const tracked = p.finally(() => {
      if (inFlight.current === tracked) inFlight.current = null;
      setBusy(false);
    });
    inFlight.current = tracked;
    setBusy(true);
    return tracked;
  }, []);

  return { run, busy };
}
