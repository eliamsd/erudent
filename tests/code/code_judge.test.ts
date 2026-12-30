import { describe, expect, it } from "vitest";
import {
  defaultJudge,
  getJudge,
  UnavailableJudge,
  type JudgeRequest,
} from "@/lib/code-judge";

const reason = "Code judging is not configured";

describe("UnavailableJudge", () => {
  it("reports unavailable for several requests", async () => {
    const judge = new UnavailableJudge();
    for (const language of ["python", "cpp", "nope"]) {
      const res = await judge.judge({ language, source: "print(1)" });
      expect(res).toEqual({ status: "unavailable", reason });
    }
  });

  it("never throws for odd input", async () => {
    const odd: unknown[] = [
      null,
      undefined,
      {},
      { language: "x", source: "" },
      { language: "x", source: "a".repeat(1_000_000) },
      { language: "klingon", source: "q" },
      { language: "python", source: "x", timeLimitMs: -5 },
      { language: "python", source: "x", timeLimitMs: NaN },
      new Proxy(
        {},
        {
          get() {
            throw new Error("touched");
          },
        },
      ),
    ];
    for (const o of odd) {
      await expect(
        defaultJudge.judge(o as unknown as JudgeRequest),
      ).resolves.toMatchObject({ status: "unavailable" });
    }
  });

  it("returns deep-equal, independent results across inputs", async () => {
    const a = await defaultJudge.judge({ language: "a", source: "1" });
    const b = await defaultJudge.judge({ language: "b", source: "2" });
    expect(a).toEqual(b);
    (a as { reason: string }).reason = "changed";
    const c = await defaultJudge.judge({ language: "a", source: "1" });
    expect(c).toEqual({ status: "unavailable", reason });
  });

  it("getJudge returns the default", () => {
    expect(getJudge()).toBe(defaultJudge);
  });

  it("narrows on status", async () => {
    const res = await getJudge().judge({ language: "python", source: "" });
    if (res.status === "unavailable") {
      expect(res.reason).toBe(reason);
    } else {
      expect.unreachable("should be unavailable");
    }
  });
});
