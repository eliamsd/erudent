import { describe, expect, test } from "vitest";
import { singleFlight } from "@/lib/single-flight";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("singleFlight", () => {
  test("a double tap before settle calls fn once and shares the promise", async () => {
    let calls = 0;
    const d = deferred<string>();
    const sf = singleFlight(() => {
      calls++;
      return d.promise;
    });
    const p1 = sf.run();
    const p2 = sf.run();
    expect(calls).toBe(1);
    expect(p2).toBe(p1);
    d.resolve("ok");
    await expect(p1).resolves.toBe("ok");
    await expect(p2).resolves.toBe("ok");
  });

  test("a call after settle runs fn again", async () => {
    let calls = 0;
    const sf = singleFlight(async () => ++calls);
    await expect(sf.run()).resolves.toBe(1);
    await expect(sf.run()).resolves.toBe(2);
    expect(calls).toBe(2);
  });

  test("isBusy goes true while in flight, then false", async () => {
    const d = deferred<void>();
    const sf = singleFlight(() => d.promise);
    expect(sf.isBusy()).toBe(false);
    const p = sf.run();
    expect(sf.isBusy()).toBe(true);
    d.resolve();
    await p;
    expect(sf.isBusy()).toBe(false);
  });

  test("a rejection reaches the caller and resets busy", async () => {
    const d = deferred<void>();
    const sf = singleFlight(() => d.promise);
    const p = sf.run();
    expect(sf.isBusy()).toBe(true);
    d.reject(new Error("boom"));
    await expect(p).rejects.toThrow("boom");
    expect(sf.isBusy()).toBe(false);
  });

  test("a sync fn works, including a sync throw", async () => {
    let calls = 0;
    const ok = singleFlight((n: number) => {
      calls++;
      return n * 2;
    });
    await expect(ok.run(4)).resolves.toBe(8);
    expect(calls).toBe(1);

    const bad = singleFlight(() => {
      throw new Error("sync");
    });
    await expect(bad.run()).rejects.toThrow("sync");
    expect(bad.isBusy()).toBe(false);
  });
});
