import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as erudent from "@/lib/erudent";

// Paste reports, the new focus_event shape and ban notices in the browser.
// No DOM test environment exists in this repo, so components are checked through their source.

type RpcError = { message: string; details?: string | null; code?: string; hint?: string | null };

function fakeSb(data: unknown, error: RpcError | null = null) {
  const calls: unknown[][] = [];
  const sb = {
    rpc: async (...args: unknown[]) => {
      calls.push(args);
      return { data: error ? null : data, error };
    },
  };
  return { sb, calls };
}

const api = erudent.api as unknown as Record<string, ((...a: unknown[]) => Promise<unknown>) | undefined>;
const mod = erudent as unknown as Record<string, unknown>;

type BannedLike = Error & { permanent: boolean; endsAt: string | null };
function BannedError(): new (details?: string | null) => BannedLike {
  expect(typeof mod.BannedError, "erudent exports a BannedError class").toBe("function");
  return mod.BannedError as new (details?: string | null) => BannedLike;
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected a rejection");
}

const strip = (src: string) =>
  src
    .replace(/\r\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
const matchRoom = strip(readFileSync(join(__dirname, "../../src/components/MatchRoom.tsx"), "utf8"));
const lobby = strip(readFileSync(join(__dirname, "../../src/components/Lobby.tsx"), "utf8"));

describe("api.reportPaste and api.myBan", () => {
  test("reportPaste calls report_paste with the match and slot", async () => {
    expect(typeof api.reportPaste).toBe("function");
    const { sb, calls } = fakeSb({ status: "locked", slot: "B" });
    expect(await api.reportPaste!(sb, "m1", "B")).toEqual({ status: "locked", slot: "B" });
    expect(calls).toEqual([["report_paste", { p_match: "m1", p_slot: "B" }]]);
  });

  test("myBan calls my_ban and passes its result through (null when not banned)", async () => {
    expect(typeof api.myBan).toBe("function");
    const ban = { startsAt: "2026-12-01T00:00:00Z", endsAt: "2099-01-01T00:00:00Z", flagCount: 3 };
    const one = fakeSb(ban);
    expect(await api.myBan!(one.sb)).toEqual(ban);
    expect(one.calls[0][0]).toBe("my_ban");
    const none = fakeSb(null);
    expect(await api.myBan!(none.sb)).toBeNull();
  });
});

describe("BannedError", () => {
  test("a 'banned' error from the queue becomes a BannedError; DETAIL 'permanent' is permanent", async () => {
    const Banned = BannedError();
    const { sb } = fakeSb(null, { message: "banned", details: "permanent", code: "P0001" });
    const e = (await rejection(erudent.api.joinQueue(sb as never))) as BannedLike;
    expect(e).toBeInstanceOf(Banned);
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toMatch(/banned/);
    expect(e.permanent).toBe(true);
    expect(e.endsAt).toBeNull();
  });

  test("an ISO DETAIL is the end date", async () => {
    const Banned = BannedError();
    const { sb } = fakeSb(null, { message: "banned", details: "2099-01-01T00:00:00.000Z", code: "P0001" });
    const e = (await rejection(erudent.api.joinQueue(sb as never))) as BannedLike;
    expect(e).toBeInstanceOf(Banned);
    expect(e.permanent).toBe(false);
    expect(new Date(String(e.endsAt)).toISOString()).toBe("2099-01-01T00:00:00.000Z");
  });

  test("friend duel calls also raise BannedError", async () => {
    const Banned = BannedError();
    const { sb } = fakeSb(null, { message: "banned", details: "permanent" });
    expect(await rejection(erudent.api.createFriendMatch(sb as never))).toBeInstanceOf(Banned);
    expect(await rejection(erudent.api.joinFriendMatch(sb as never, "ABCDEF"))).toBeInstanceOf(Banned);
  });

  test("a missing or unreadable DETAIL is neither permanent nor dated", () => {
    const Banned = BannedError();
    for (const d of [undefined, null, "", "not a date"]) {
      const e = new Banned(d);
      expect(e.permanent, String(d)).toBe(false);
      expect(e.endsAt, String(d)).toBeNull();
    }
  });

  test("other errors are unchanged", async () => {
    const Banned = BannedError();
    const { sb } = fakeSb(null, { message: "rate_limited" });
    const e = await rejection(erudent.api.joinQueue(sb as never));
    expect(e).not.toBeInstanceOf(Banned);
    expect((e as Error).message).toBe("rate_limited");
  });
});

describe("friendlyError for bans", () => {
  test("permanent says permanent", () => {
    const Banned = BannedError();
    expect(erudent.friendlyError(new Banned("permanent"))).toMatch(/permanent/i);
  });

  test("a dated ban shows the end date, not 'permanent'", () => {
    const Banned = BannedError();
    const text = erudent.friendlyError(new Banned("2099-01-01T00:00:00.000Z"));
    expect(text).toMatch(/2099/);
    expect(text).not.toMatch(/permanent/i);
  });

  test("an unknown end is a generic ban message, never 'permanent'", () => {
    const Banned = BannedError();
    const generic = erudent.friendlyError(new Error("zzz"));
    for (const e of [new Banned(undefined), new Banned("garbage"), new Error("banned")]) {
      const text = erudent.friendlyError(e);
      expect(text).toMatch(/banned/i);
      expect(text).not.toMatch(/permanent/i);
      expect(text).not.toBe(generic);
    }
  });

  test("a ban that has already ended says so", () => {
    const Banned = BannedError();
    const text = erudent.friendlyError(new Banned("2000-01-01T00:00:00.000Z"));
    expect(text).toMatch(/ended/i);
    expect(text).not.toMatch(/permanent/i);
  });
});

describe("MatchRoom", () => {
  /** The paste handler: an inline arrow after onPaste=, or the named function it points to. */
  function pasteHandler(): string {
    const at = matchRoom.indexOf("onPaste={");
    expect(at, "the answer input has an onPaste handler").toBeGreaterThan(-1);
    const named = matchRoom.slice(at).match(/^onPaste=\{\s*([A-Za-z_$][\w$]*)\s*\}/);
    if (!named) return matchRoom.slice(at, at + 600);
    const def = matchRoom.search(new RegExp(`(function\\s+${named[1]}\\b|const\\s+${named[1]}\\s*=)`));
    expect(def, `definition of ${named[1]}`).toBeGreaterThan(-1);
    return matchRoom.slice(def, def + 900);
  }

  test("pasting into the answer box is blocked and reported", () => {
    const body = pasteHandler();
    expect(body).toMatch(/\.preventDefault\(\)/);
    expect(matchRoom).toMatch(/api\.reportPaste\(/);
  });

  test("handles the server's focus_event statuses: warning with strikes, forfeited", () => {
    expect(matchRoom).not.toMatch(/forfeited_question/);
    expect(matchRoom).not.toMatch(/["']flagged["']/);
    expect(matchRoom).toMatch(/["']forfeited["']/);
    expect(matchRoom).toMatch(/\.strikes\b/);
  });

  test("no copy promises the old 'lose the problem on screen' rule", () => {
    expect(matchRoom).not.toMatch(/lose\s+the\s+(problem|question)\s+on\s+screen/);
  });
});

describe("Lobby", () => {
  test("looks up the ban when the error carries no end date", () => {
    expect(lobby).toMatch(/BannedError/);
    expect(lobby).toMatch(/api\.myBan\(/);
  });
});
