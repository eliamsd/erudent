import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeAnswer } from "@/lib/answers";

const FILE = resolve(__dirname, "../supabase/questions/math-amc10-v1.json");

type Draft = { id: string; answer: string; check: { computed: boolean } };
const drafts = JSON.parse(readFileSync(FILE, "utf8")) as Draft[];

// Exact helpers. Answers are returned as "n" or "n/d" strings; normalizeAnswer reduces them.
const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd(b, a % b));
const frac = (n: number | bigint, d: number | bigint) => `${n}/${d}`;
const isqrt = (n: number) => {
  const r = Math.round(Math.sqrt(n));
  return r * r === n ? r : -1;
};
/** Twice the signed area of a polygon (shoelace), exact for integer coordinates. */
const area2 = (pts: [number, number][]) =>
  Math.abs(pts.reduce((s, [x, y], i) => {
    const [nx, ny] = pts[(i + 1) % pts.length];
    return s + x * ny - nx * y;
  }, 0));
function combos<T>(items: T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (items.length < k) return [];
  const [head, ...rest] = items;
  return [...combos(rest, k - 1).map((c) => [head, ...c]), ...combos(rest, k)];
}
function perms<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((x, i) => perms([...items.slice(0, i), ...items.slice(i + 1)]).map((p) => [x, ...p]));
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

const BRUTE: Record<string, () => string> = {
  "amc10-r01": () => String(range(1, 499).filter((n) => (n % 6 === 0) !== (n % 15 === 0)).length),
  "amc10-r02": () => String(range(1, 360).filter((d) => 360 % d === 0 && isqrt(d) >= 0).reduce((s, d) => s + d, 0)),
  "amc10-r03": () => String(7n ** 2026n % 1000n),
  "amc10-r04": () => {
    let n = 0;
    for (const a of range(1, 72)) for (const b of range(1, 72)) if ((a * b) / gcd(a, b) === 72) n++;
    return String(n);
  },
  "amc10-r05": () => {
    let n = 1;
    while (!(n % 7 === 3 && n % 9 === 4 && n % 11 === 5)) n++;
    return String(n);
  },
  "amc10-r06": () => {
    const hits = range(-201, 201).filter((a) => Math.abs(a % 2) === 1 && a + (a + 2) + (a + 4) === 141);
    expect(hits).toHaveLength(1);
    return String(hits[0] + 4);
  },
  "amc10-r07": () => {
    const roots = range(-100, 100).filter((t) => t * t - 10 * t + 21 === 0);
    expect(roots).toHaveLength(2);
    const [x, y] = roots;
    expect([x + y, x * y]).toEqual([10, 21]);
    return String(x ** 3 + y ** 3);
  },
  "amc10-r08": () => {
    const hits: number[] = [];
    for (const a of range(-100, 100))
      for (const d of range(-50, 50)) {
        const t = (k: number) => a + (k - 1) * d;
        if (t(4) === 17 && t(11) === 52) hits.push(range(1, 20).reduce((s, k) => s + t(k), 0));
      }
    expect(hits).toHaveLength(1);
    return String(hits[0]);
  },
  "amc10-r09": () => {
    const ks = range(1, 100).filter((k) => 4 * k + 6 === 5 * k);
    expect(ks).toHaveLength(1);
    return String(5 * ks[0]);
  },
  "amc10-r10": () =>
    String(range(-1000, 1000).filter((n) => n !== -3 && (n * n + 2 * n + 20) % (n + 3) === 0).reduce((s, n) => s + n, 0)),
  "amc10-r11": () => {
    // Bounding box 6 x 9 minus the three right triangles around the edges.
    const box = 6 * 9;
    const cut = (6 * 3) / 2 + (3 * 6) / 2 + (3 * 9) / 2;
    expect(2 * (box - cut)).toBe(area2([[1, 2], [7, 5], [4, 11]]));
    return frac(2 * (box - cut), 2);
  },
  "amc10-r12": () => {
    let n = 0;
    for (const x of range(-5, 5)) for (const y of range(-5, 5)) if (x * x + y * y < 25) n++;
    return String(n);
  },
  "amc10-r13": () => {
    const v: [number, number][] = [[0, 0], [12, 0], [12, 5], [0, 5]];
    const out = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const [p, a, b] = [v[i], v[(i + 1) % 4], v[(i + 3) % 4]]; // diagonal a-b skips vertex p
      const cross = Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
      const len = isqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
      out.add(normalizeAnswer(frac(cross, len)) ?? "bad");
    }
    expect(out.size).toBe(1);
    return [...out][0];
  },
  "amc10-r14": () => {
    let n = 0;
    for (const a of range(1, 30)) for (const b of range(a, 30)) {
      const c = 30 - a - b;
      if (c >= b && a + b > c) n++;
    }
    return String(n);
  },
  "amc10-r15": () => String(range(1, 1000).filter((b) => isqrt(576 + b * b) > 0).length),
  "amc10-r16": () =>
    String(range(1000, 9999).filter((n) => {
      const d = String(n).split("").map(Number);
      return d.every((x, i) => i === 0 || d[i - 1] < x);
    }).length),
  "amc10-r17": () => {
    let n = 0;
    for (const a of range(1, 6)) for (const b of range(1, 6)) if ((a * b) % 4 === 0) n++;
    return frac(n, 36);
  },
  "amc10-r18": () => {
    const seen = new Set(perms("PEPPER".split("")).map((p) => p.join("")));
    return String([...seen].filter((s) => !s.includes("PP")).length);
  },
  "amc10-r19": () => {
    const all = combos(range(1, 10), 3);
    return frac(all.filter((c) => (c[0] + c[1] + c[2]) % 3 === 0).length, all.length);
  },
  "amc10-r20": () => {
    let n = 0;
    for (let m = 0; m < 1 << 12; m++) if ((m & (m >> 1)) === 0) n++;
    return String(n);
  },
  "amc10-p01": () => String(3n ** 2027n % 10n),
  "amc10-p02": () => String(range(1, 2520).filter((d) => 2520 % d === 0).length),
  "amc10-p03": () => {
    let [a, b] = [2n ** 24n - 1n, 2n ** 18n - 1n];
    while (b !== 0n) [a, b] = [b, a % b];
    return String(a);
  },
  "amc10-p04": () => {
    let f = 1n;
    for (let i = 2n; i <= 125n; i++) f *= i;
    const s = f.toString();
    return String(s.length - s.replace(/0+$/, "").length);
  },
  "amc10-p05": () => String(range(1, 100).filter((n) => (n * n + n + 1) % 7 === 0).length),
  "amc10-p06": () => String(range(1, 100).reduce((s, k) => s + (k % 2 === 1 ? k : -k), 0)),
  "amc10-p07": () => {
    const xs = range(-1000, 1000).filter((x) => 2 * (x - 3) === 5 * x + 9);
    expect(xs).toHaveLength(1);
    return String(xs[0] ** 2);
  },
  "amc10-p08": () => {
    // [2 3; 5 -1][a b] = [31 18]
    const det = 2 * -1 - 3 * 5;
    const a = (31 * -1 - 3 * 18) / det;
    const b = (2 * 18 - 31 * 5) / det;
    expect([2 * a + 3 * b, 5 * a - b]).toEqual([31, 18]);
    return String(a * b);
  },
  "amc10-p09": () => {
    const rs = range(1, 20).filter((r) => (6 / r) * r ** 4 === 162);
    expect(rs).toHaveLength(1);
    const r = rs[0];
    const a = 6 / r;
    return String(range(0, 5).reduce((s, k) => s + a * r ** k, 0));
  },
  "amc10-p10": () => {
    const den = 6 * 9 * 12;
    const rate = den / 6 + den / 9 - den / 12; // tank per hour, times den
    return frac(den, rate);
  },
  "amc10-p11": () => {
    // Diagonal from (-5,0) to (5,0); the other two corners are (0,5) and (0,-5).
    const sq: [number, number][] = [[-5, 0], [0, -5], [5, 0], [0, 5]];
    const sides = sq.map(([x, y], i) => (sq[(i + 1) % 4][0] - x) ** 2 + (sq[(i + 1) % 4][1] - y) ** 2);
    expect(new Set(sides).size).toBe(1);
    return frac(area2(sq), 2);
  },
  "amc10-p12": () => {
    const [A, B, C]: [number, number][] = [[0, 0], [8, 0], [2, 6]];
    const mid = (p: [number, number], q: [number, number]): [number, number] => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    return frac(area2([mid(A, B), mid(B, C), mid(C, A)]), 2);
  },
  "amc10-p13": () => {
    let n = 0;
    for (const x of range(-9, 9)) for (const y of range(-9, 9)) if (x * x + y * y === 65) n++;
    return String(n);
  },
  "amc10-p14": () => {
    const B: [number, number] = [0, 0];
    const C: [number, number] = [14, 0];
    const As: [number, number][] = [];
    for (const x of range(-20, 20)) for (const y of range(1, 20)) if (x * x + y * y === 169 && (x - 14) ** 2 + y * y === 225) As.push([x, y]);
    expect(As).toHaveLength(1);
    const A = As[0];
    const cross = Math.abs((A[0] - C[0]) * (B[1] - C[1]) - (A[1] - C[1]) * (B[0] - C[0]));
    return frac(cross, isqrt((A[0] - C[0]) ** 2 + (A[1] - C[1]) ** 2));
  },
  "amc10-p15": () => {
    const pts: [number, number][] = [[0, 0], [16, 0], [0, 12]]; // doubled so half-integer centers are integers
    const hits: number[] = [];
    for (const x of range(-40, 40)) for (const y of range(-40, 40)) {
      const d = pts.map(([px, py]) => (px - x) ** 2 + (py - y) ** 2);
      if (d[0] === d[1] && d[1] === d[2]) hits.push(d[0]);
    }
    expect(hits).toHaveLength(1);
    return frac(hits[0], 4);
  },
  "amc10-p16": () => {
    const people = range(0, 10); // 0-5 boys, 6-10 girls
    return String(combos(people, 4).filter((c) => c.some((p) => p >= 6)).length);
  },
  "amc10-p17": () => {
    let n = 0;
    for (let m = 0; m < 32; m++) if (m.toString(2).split("").filter((c) => c === "1").length >= 4) n++;
    return frac(n, 32);
  },
  "amc10-p18": () =>
    String(range(1, 999).filter((n) => String(n).split("").reduce((s, c) => s + Number(c), 0) === 10).length),
  "amc10-p19": () => {
    const bag = ["R", "R", "R", "R", "B", "B", "B", "B", "B", "B"];
    let same = 0;
    let all = 0;
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) if (i !== j) {
      all++;
      if (bag[i] === bag[j]) same++;
    }
    return frac(same, all);
  },
  "amc10-p20": () => {
    let total = 0;
    for (const a of range(1, 6)) for (const b of range(1, 6)) for (const c of range(1, 6)) total += Math.max(a, b, c);
    return frac(total, 216);
  },
};

describe("math-amc10-v1.json brute-force checks", () => {
  test("normalizeAnswer edge cases", () => {
    expect(normalizeAnswer("6/8")).toBe("3/4");
    expect(normalizeAnswer(" -3 / 4 ")).toBe("-3/4");
    expect(normalizeAnswer("0")).toBe("0");
    expect(normalizeAnswer("4/1")).toBe("4");
    expect(normalizeAnswer("0.75")).toBe("3/4");
  });

  test("brute-forced ids are exactly the drafts marked check.computed", () => {
    const computed = drafts.filter((d) => d.check.computed).map((d) => d.id).sort();
    expect(Object.keys(BRUTE).sort()).toEqual(computed);
  });

  test.each(Object.keys(BRUTE))("%s matches its independent computation", (id) => {
    const draft = drafts.find((d) => d.id === id);
    expect(draft, id).toBeDefined();
    expect(normalizeAnswer(BRUTE[id]())).toBe(draft!.answer);
  });
});
