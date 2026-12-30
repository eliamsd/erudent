"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import QuestionCanvas from "@/components/QuestionCanvas";
import { start, answer, finish } from "@/app/try/actions";
// Type-only: src/lib/guest.ts imports node:crypto, which can't be bundled for the client.
import type { GuestQuestion, GuestResult } from "@/lib/guest";

// Same copy as GUEST_GENERIC_MESSAGE in src/lib/guest.ts (kept in sync by hand for the reason above).
const GUEST_GENERIC_MESSAGE = "Something went wrong. Please try again.";

const QUESTIONS = 3;
const LIMIT_MS = 120_000;
const SIGN_IN_HREF = "/login?next=/play";

const mono = "font-mono text-[11px] tracking-[0.12em] uppercase";
const card = "rounded-(--radius-lg) border border-line bg-surface";
const primary =
  "inline-flex h-11 flex-none cursor-pointer items-center justify-center rounded-(--radius-md) bg-text px-[22px] text-[15px] font-semibold text-bg hover:bg-text/90 disabled:cursor-default disabled:opacity-40";
const secondary =
  "inline-flex h-11 flex-none cursor-pointer items-center justify-center rounded-(--radius-md) border border-line px-5 text-[15px] text-text hover:border-text-muted disabled:cursor-default disabled:opacity-40";
const caption = "text-[13px] leading-[18px] text-text-muted";

/** m:ss, floored to whole seconds; negatives read 0:00. */
function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Choices arrive untyped; only a non-empty list of strings is playable. */
function choiceList(choices: unknown): string[] | null {
  if (!Array.isArray(choices)) return null;
  const list = choices.filter((c): c is string => typeof c === "string");
  return list.length > 0 ? list : null;
}

/** The guest result: score and time only, plus the sign-in CTA. */
export function GuestResultView({ score, totalMs }: { score: number; totalMs: number }) {
  return (
    <section aria-labelledby="guest-result-heading" className={`${card} flex flex-col items-center px-6 py-10 text-center md:px-10 md:py-12`}>
      <p className={`${mono} text-text-muted`}>Round over · vs Recorded run</p>
      <h1 id="guest-result-heading" className="mt-4 text-[26px] leading-[32px] font-semibold tracking-[-0.03em]">
        Your result
      </h1>
      <dl className="mt-8 grid w-full max-w-[360px] grid-cols-2 border-y border-line">
        <div className="flex flex-col items-center gap-2 py-6">
          <dt className={`${mono} text-text-muted`}>Score</dt>
          <dd className="font-mono text-[44px] leading-none font-medium tracking-[-0.04em] tabular-nums">{`${score}/${QUESTIONS}`}</dd>
        </div>
        <div className="flex flex-col items-center gap-2 border-l border-line py-6">
          <dt className={`${mono} text-text-muted`}>Time</dt>
          <dd className="font-mono text-[44px] leading-none font-medium tracking-[-0.04em] tabular-nums">{formatTime(totalMs)}</dd>
        </div>
      </dl>
      <Link href={SIGN_IN_HREF} className={`${primary} mt-8 w-full max-w-[360px]`}>
        Save your result and get a rank
      </Link>
      <Link href="/" className="mt-3 inline-flex min-h-11 items-center text-[14px] text-text-muted hover:text-text">
        Back to home
      </Link>
    </section>
  );
}

function ErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-5 text-center">
      <p role="alert" className="max-w-[440px] text-[17px] leading-[26px]">
        {message}
      </p>
      <div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row">
        <button type="button" onClick={onRetry} className={primary}>
          Try again
        </button>
        <Link href={SIGN_IN_HREF} className={secondary}>
          Sign in
        </Link>
      </div>
    </div>
  );
}

type Phase = "intro" | "starting" | "playing" | "finishing" | "result" | "error";
type Match = { matchId: string; questions: GuestQuestion[] };

/**
 * One guest round, all state in React: intro -> playing -> result (or error).
 * A fresh mount (reload, back) always shows the intro, and start() only runs on tap.
 */
export default function GuestMatch() {
  const [phase, setPhase] = useState<Phase>("intro");
  const [match, setMatch] = useState<Match | null>(null);
  const [current, setCurrent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState(LIMIT_MS);
  const [result, setResult] = useState<GuestResult | null>(null);
  const [message, setMessage] = useState(GUEST_GENERIC_MESSAGE);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const finishingRef = useRef(false);
  const busyRef = useRef(false);
  // Bumped on reset/unmount so late responses from an old round are dropped.
  const runRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      runRef.current += 1;
      clearTimer();
    },
    [clearTimer],
  );

  const fail = useCallback(
    (msg: string) => {
      clearTimer();
      finishingRef.current = true; // nothing else may run for this round
      setMessage(msg || GUEST_GENERIC_MESSAGE);
      setPhase("error");
    },
    [clearTimer],
  );

  const doFinish = useCallback(
    async (matchId: string) => {
      if (finishingRef.current) return;
      finishingRef.current = true;
      clearTimer();
      const run = runRef.current;
      setPhase("finishing");
      try {
        const res = await finish(matchId);
        if (run !== runRef.current) return;
        if (!res.ok) {
          setMessage(res.message || GUEST_GENERIC_MESSAGE);
          setPhase("error");
          return;
        }
        setResult(res.data);
        setPhase("result");
      } catch {
        if (run !== runRef.current) return;
        setMessage(GUEST_GENERIC_MESSAGE);
        setPhase("error");
      }
    },
    [clearTimer],
  );

  const begin = useCallback(async () => {
    if (phase === "starting") return;
    const run = ++runRef.current;
    clearTimer();
    finishingRef.current = false;
    busyRef.current = false;
    setBusy(false);
    setResult(null);
    setMatch(null);
    setCurrent(0);
    setPhase("starting");
    try {
      const res = await start();
      if (run !== runRef.current) return;
      if (!res.ok) return fail(res.message);
      if (!res.data.questions.length) return fail(GUEST_GENERIC_MESSAGE);
      const data = res.data;
      setMatch(data);
      setRemaining(LIMIT_MS);
      setPhase("playing");
      const deadline = Date.now() + LIMIT_MS;
      timerRef.current = setInterval(() => {
        const left = deadline - Date.now();
        setRemaining(Math.max(0, left));
        if (left <= 0) void doFinish(data.matchId);
      }, 250);
    } catch {
      if (run !== runRef.current) return;
      fail(GUEST_GENERIC_MESSAGE);
    }
  }, [phase, clearTimer, fail, doFinish]);

  const reset = useCallback(() => {
    runRef.current += 1;
    clearTimer();
    finishingRef.current = false;
    busyRef.current = false;
    setBusy(false);
    setMatch(null);
    setResult(null);
    setCurrent(0);
    setRemaining(LIMIT_MS);
    setPhase("intro");
  }, [clearTimer]);

  const pick = useCallback(
    async (choice: string) => {
      if (!match || busyRef.current || finishingRef.current) return;
      const question = match.questions[current];
      if (!question) return;
      busyRef.current = true;
      setBusy(true);
      const run = runRef.current;
      try {
        const res = await answer(match.matchId, question.idx, choice);
        if (run !== runRef.current || finishingRef.current) return;
        if (!res.ok) return fail(res.message);
        const next = current + 1;
        if (next >= match.questions.length) {
          void doFinish(match.matchId);
        } else {
          setCurrent(next);
        }
      } catch {
        if (run !== runRef.current || finishingRef.current) return;
        fail(GUEST_GENERIC_MESSAGE);
      } finally {
        if (run === runRef.current) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    },
    [match, current, fail, doFinish],
  );

  if (phase === "result" && result) {
    return <GuestResultView score={result.score} totalMs={result.totalMs} />;
  }

  if (phase === "error") {
    return (
      <section aria-label="Guest round" className={`${card} px-6 py-10 md:px-10 md:py-12`}>
        <ErrorPanel message={message} onRetry={reset} />
      </section>
    );
  }

  if (phase === "intro" || phase === "starting") {
    return (
      <section aria-labelledby="guest-intro-heading" className={`${card} flex flex-col items-center px-6 py-10 text-center md:px-10 md:py-14`}>
        <p className={`${mono} text-text-muted`}>Guest round</p>
        <h1 id="guest-intro-heading" className="mt-4 max-w-[480px] text-[clamp(28px,6vw,36px)] leading-[1.1] font-semibold tracking-[-0.035em] text-balance">
          Try a duel
        </h1>
        <p className="mt-4 text-[17px] text-text-muted">3 questions, about 2 min, vs Recorded run</p>
        <button
          type="button"
          onClick={() => void begin()}
          disabled={phase === "starting"}
          aria-busy={phase === "starting"}
          className={`${primary} mt-8 w-full max-w-[320px]`}
        >
          {phase === "starting" ? "Starting…" : "Start"}
        </button>
        <p className={`${caption} mt-4`}>No account needed. One try per question.</p>
      </section>
    );
  }

  // playing / finishing
  const question = match?.questions[current] ?? null;
  const choices = question ? choiceList(question.choices) : null;
  const total = match?.questions.length ?? QUESTIONS;
  const finishing = phase === "finishing";
  const low = remaining <= 15_000;

  return (
    <section aria-label="Guest round" className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-4 border-b border-line pb-4">
        <p className={`${mono} min-w-0 truncate text-text-muted`}>
          You <span className="px-1">vs</span> <span className="text-text">Recorded run</span>
        </p>
        <p
          aria-label={`Time left ${formatTime(remaining)}`}
          className={`font-mono text-[22px] leading-none font-medium tracking-[-0.02em] tabular-nums ${low ? "text-accent-text" : "text-text"}`}
        >
          {formatTime(remaining)}
        </p>
      </div>

      <ol aria-label="Progress" className="grid grid-cols-3 gap-1.5">
        {Array.from({ length: total }, (_, i) => (
          <li key={i} className="flex flex-col gap-1.5">
            <span className={`font-mono text-[11px] tracking-[0.1em] ${i === current ? "text-text" : "text-text-muted"}`}>
              {String(i + 1).padStart(2, "0")}
              <span className="sr-only">{i < current ? " answered" : i === current ? " current" : ""}</span>
            </span>
            <span aria-hidden="true" className={`h-1 w-full rounded-full ${i < current || (finishing && i === current) ? "bg-text" : i === current ? "bg-text-muted" : "bg-line"}`} />
          </li>
        ))}
      </ol>

      <div className={`${card} flex flex-col gap-6 p-5 md:p-8`}>
        {finishing ? (
          <p aria-busy="true" role="status" className="py-10 text-center text-text-muted">
            Scoring your round…
          </p>
        ) : question ? (
          <>
            <p className={`${mono} text-text-muted`}>
              Question {current + 1} of {total}
            </p>
            <div className="w-full">
              <QuestionCanvas text={question.prompt} />
            </div>
            {choices ? (
              <div role="group" aria-label="Choices" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {choices.map((c, i) => (
                  <button
                    key={`${i}-${c}`}
                    type="button"
                    disabled={busy}
                    onClick={() => void pick(c)}
                    className="flex min-h-12 cursor-pointer items-center gap-3 rounded-(--radius-md) border border-line bg-bg px-4 py-3 text-left font-mono text-[17px] text-text hover:border-text-muted disabled:cursor-default disabled:opacity-50"
                  >
                    <span className="flex-none text-[12px] text-text-muted">{String.fromCharCode(65 + i)}</span>
                    <span className="min-w-0 break-words">{c}</span>
                  </button>
                ))}
              </div>
            ) : (
              <ErrorPanel message={GUEST_GENERIC_MESSAGE} onRetry={reset} />
            )}
          </>
        ) : (
          <ErrorPanel message={GUEST_GENERIC_MESSAGE} onRetry={reset} />
        )}
      </div>
      <p className={caption}>Two minutes for all three. When time runs out, the round is scored as it stands.</p>
    </section>
  );
}
