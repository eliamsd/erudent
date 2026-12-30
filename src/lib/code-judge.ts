export type JudgeRequest = {
  language: string;
  source: string;
  stdin?: string;
  timeLimitMs?: number;
};

export type JudgeResult =
  | { status: "unavailable"; reason: string }
  | {
      status: "ok";
      stdout: string;
      stderr: string;
      exitCode: number;
      timeMs: number;
    };

export interface JudgeClient {
  judge(req: JudgeRequest): Promise<JudgeResult>;
}

/** Default judge: always reports unavailable and never runs anything. */
export class UnavailableJudge implements JudgeClient {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  judge(_req: JudgeRequest): Promise<JudgeResult> {
    return Promise.resolve({
      status: "unavailable",
      reason: "Code judging is not configured",
    });
  }
}

export const defaultJudge: JudgeClient = new UnavailableJudge();

export function getJudge(): JudgeClient {
  return defaultJudge;
}
