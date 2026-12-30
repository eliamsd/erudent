import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { normalizeAnswer } from "@/lib/answers";

// Every answer in math-amc12-v1.json is recomputed here from scratch. No solver reads the stored answer.
const FILE = join(resolve(__dirname, ".."), "supabase/questions/math-amc12-v1.json");

type Draft = { id: string; answer: string };

// Exact rationals as [numerator, denominator] with denominator > 0, always reduced.
type Q = [bigint, bigint];
const babs = (x: bigint) => (x < 0n ? -x : x);
const bgcd = (a: bigint, b: bigint): bigint => (b === 0n ? babs(a) : bgcd(b, a % b));
function q(n: bigint | number, d: bigint | number = 1n): Q {
  let num = BigInt(n);
  let den = BigInt(d);
  if (den === 0n) throw new Error("zero denominator");
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const g = bgcd(num, den) || 1n;
  return [num / g, den / g];
}
const add = (a: Q, b: Q): Q => q(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const sub = (a: Q, b: Q): Q => q(a[0] * b[1] - b[0] * a[1], a[1] * b[1]);
const mul = (a: Q, b: Q): Q => q(a[0] * b[0], a[1] * b[1]);
const div = (a: Q, b: Q): Q => q(a[0] * b[1], a[1] * b[0]);
const eq = (a: Q, b: Q) => a[0] === b[0] && a[1] === b[1];
const str = (a: Q) => (a[1] === 1n ? a[0].toString() : `${a[0]}/${a[1]}`);
const isqrt = (n: bigint): bigint => {
  if (n < 0n) return -1n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  while (x * x > n) x--;
  while ((x + 1n) * (x + 1n) <= n) x++;
  return x;
};
/** Exact square root of a rational, or null if it isn't a rational square. */
function qsqrt(a: Q): Q | null {
  const n = isqrt(a[0]);
  const d = isqrt(a[1]);
  return n >= 0n && n * n === a[0] && d * d === a[1] ? q(n, d) : null;
}
/** Twice the signed area of triangle PQR. */
const cross2 = (p: Q[], r: Q[], s: Q[]) => sub(mul(sub(r[0], p[0]), sub(s[1], p[1])), mul(sub(s[0], p[0]), sub(r[1], p[1])));
/** Absolute polygon area by the shoelace formula. */
function shoelace(pts: Q[][]): Q {
  let total = q(0);
  for (let i = 0; i < pts.length; i++) {
    const [a, b] = [pts[i], pts[(i + 1) % pts.length]];
    total = add(total, sub(mul(a[0], b[1]), mul(b[0], a[1])));
  }
  return q(babs(total[0]), total[1] * 2n);
}
/** Solves a square linear system exactly by Cramer's rule. */
function cramer(m: Q[][], rhs: Q[]): Q[] {
  const det = (a: Q[][]): Q => {
    if (a.length === 1) return a[0][0];
    let total = q(0);
    for (let c = 0; c < a.length; c++) {
      const minor = a.slice(1).map((row) => row.filter((_, j) => j !== c));
      const term = mul(a[0][c], det(minor));
      total = c % 2 === 0 ? add(total, term) : sub(total, term);
    }
    return total;
  };
  const d = det(m);
  return m.map((_, c) => div(det(m.map((row, r) => row.map((v, j) => (j === c ? rhs[r] : v)))), d));
}
const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd(b, a % b));
const divisorCount = (n: number) => {
  let c = 0;
  for (let d = 1; d * d <= n; d++) if (n % d === 0) c += d * d === n ? 1 : 2;
  return c;
};
const digits = (n: number) => String(n).split("").map(Number);
/** The single value found, as a string; fails if the search found zero or several. */
function only(values: Q[]): string {
  const uniq = [...new Set(values.map(str))];
  expect(uniq).toHaveLength(1);
  return uniq[0];
}

const SOLVERS: Record<string, () => string> = {
  // a + b = 7, a^3 + b^3 = 133: search a = i/100, then a^4 + b^4.
  "amc12-r01": () => {
    const found: Q[] = [];
    for (let i = -2000; i <= 2000; i++) {
      const a = q(i, 100);
      const b = sub(q(7), a);
      const cube = add(mul(mul(a, a), a), mul(mul(b, b), b));
      if (eq(cube, q(133))) found.push(add(mul(mul(a, a), mul(a, a)), mul(mul(b, b), mul(b, b))));
    }
    return only(found);
  },
  // Roots of x^3 - 4x^2 - 7x + 10, then product of (r^2 + 1).
  "amc12-r02": () => {
    const roots: number[] = [];
    for (let x = -50; x <= 50; x++) if (x ** 3 - 4 * x ** 2 - 7 * x + 10 === 0) roots.push(x);
    expect(roots).toHaveLength(3);
    return String(roots.reduce((p, r) => p * (r * r + 1), 1));
  },
  // Strictly increasing arithmetic sequences of >= 3 positive integers summing to 100.
  "amc12-r03": () => {
    let count = 0;
    for (let k = 3; k <= 100; k++)
      for (let a = 1; a <= 100; a++)
        for (let d = 1; d <= 100; d++) {
          let sum = 0;
          for (let t = 0; t < k && sum <= 100; t++) sum += a + t * d;
          if (sum === 100) count++;
        }
    return String(count);
  },
  // s = x + y + z, scan s = i/8 for 12/s + 18/s + 34/s = s.
  "amc12-r04": () => {
    const found: Q[] = [];
    for (let i = -800; i <= 800; i++) {
      if (i === 0) continue;
      const s = q(i, 8);
      const [x, y, z] = [div(q(12), s), div(q(18), s), div(q(34), s)];
      if (eq(add(add(x, y), z), s)) found.push(add(add(mul(x, x), mul(y, y)), mul(z, z)));
    }
    return only(found);
  },
  // Red r, green g, blue b: r:g = 3:4, g:b = 6:7, (r - 8):(b + 8) = 1:2. Total after the swap.
  "amc12-r05": () => {
    const found: Q[] = [];
    for (let r = 1; r <= 300; r++)
      for (let g = 1; g <= 300; g++)
        for (let b = 1; b <= 300; b++)
          if (4 * r === 3 * g && 7 * g === 6 * b && 2 * (r - 8) === b + 8) found.push(q(r - 8 + g + b + 8));
    return only(found);
  },
  // Half-width x = i/100, height y = 20 - 2x > 0 (perimeter 40), corner (x, y) on the radius-10 arc.
  "amc12-r06": () => {
    const found: Q[] = [];
    for (let i = 1; i < 1000; i++) {
      const x = q(i, 100);
      const y = sub(q(20), mul(q(2), x));
      if (y[0] > 0n && eq(add(mul(x, x), mul(y, y)), q(100))) found.push(mul(mul(q(2), x), y));
    }
    return only(found);
  },
  // Square side 12, E on CD with DE = 5, F = AE ∩ BD, area of DEF.
  "amc12-r07": () => {
    const A = [q(0), q(0)];
    const B = [q(12), q(0)];
    const D = [q(0), q(12)];
    const E = [q(5), q(12)];
    // A + t(E - A) = B + s(D - B)
    const [t] = cramer(
      [
        [sub(E[0], A[0]), sub(B[0], D[0])],
        [sub(E[1], A[1]), sub(B[1], D[1])],
      ],
      [sub(B[0], A[0]), sub(B[1], A[1])],
    );
    const F = [add(A[0], mul(t, sub(E[0], A[0]))), add(A[1], mul(t, sub(E[1], A[1])))];
    return str(shoelace([D, E, F]));
  },
  // Center (4, k), k = i/100: distance to (0,0) equals distance to y = 10.
  "amc12-r08": () => {
    const found: Q[] = [];
    for (let i = -5000; i <= 5000; i++) {
      const k = q(i, 100);
      const toLine = sub(q(10), k);
      if (eq(add(q(16), mul(k, k)), mul(toLine, toLine))) found.push(q(babs(toLine[0]), toLine[1]));
    }
    return only(found);
  },
  // Interior lattice points of the triangle (0,0), (21,0), (0,15).
  "amc12-r09": () => {
    let count = 0;
    for (let x = 1; x < 21; x++) for (let y = 1; y < 15; y++) if (15 * x + 21 * y < 315) count++;
    return String(count);
  },
  // AB = AC = 10, BC = 12: incenter to circumcenter distance.
  "amc12-r10": () => {
    const A = [q(0), q(8)];
    const B = [q(-6), q(0)];
    const C = [q(6), q(0)];
    const dist2 = (P: Q[], R: Q[]) => add(mul(sub(P[0], R[0]), sub(P[0], R[0])), mul(sub(P[1], R[1]), sub(P[1], R[1])));
    const [a, b, c] = [qsqrt(dist2(B, C))!, qsqrt(dist2(C, A))!, qsqrt(dist2(A, B))!];
    const per = add(add(a, b), c);
    const I = [0, 1].map((k) => div(add(add(mul(a, A[k]), mul(b, B[k])), mul(c, C[k])), per));
    // |P|^2 - 2P·X equal for X = A, B, C  =>  2(B - A)·P = |B|^2 - |A|^2, 2(C - A)·P = |C|^2 - |A|^2
    const sq = (P: Q[]) => add(mul(P[0], P[0]), mul(P[1], P[1]));
    const O = cramer(
      [
        [mul(q(2), sub(B[0], A[0])), mul(q(2), sub(B[1], A[1]))],
        [mul(q(2), sub(C[0], A[0])), mul(q(2), sub(C[1], A[1]))],
      ],
      [sub(sq(B), sq(A)), sub(sq(C), sq(A))],
    );
    expect(eq(dist2(O, A), dist2(O, B)) && eq(dist2(O, B), dist2(O, C))).toBe(true);
    return str(qsqrt(dist2(I, O))!);
  },
  "amc12-r11": () => {
    for (let n = 1001; ; n++) if (n % 5 === 2 && n % 7 === 3 && n % 9 === 4) return String(n);
  },
  "amc12-r12": () => {
    let count = 0;
    for (let m = 1; m <= 200; m++) for (let n = 1; n <= 200; n++) if (m * n === 3 * (m + n) + 63) count++;
    return String(count);
  },
  "amc12-r13": () => {
    const N = 12 ** 6;
    const isPow = (d: number, e: number) => Math.round(d ** (1 / e)) ** e === d;
    let count = 0;
    for (let d = 1; d <= N; d++) if (N % d === 0 && (isPow(d, 2) || isPow(d, 3))) count++;
    return String(count);
  },
  "amc12-r14": () => {
    for (let n = 7; ; n += 7) if (divisorCount(n) === 30) return String(n);
  },
  "amc12-r15": () => {
    let count = 0;
    for (let n = 1n; n <= 2026n; n++) if ((n ** 3n - n) % 120n === 0n) count++;
    return String(count);
  },
  "amc12-r16": () => {
    let count = 0;
    for (let n = 1000; n <= 9999; n++) {
      const ds = digits(n);
      if (ds[0] < ds[1] && ds[1] > ds[2] && ds[2] > ds[3]) count++;
    }
    return String(count);
  },
  "amc12-r17": () => {
    let count = 0;
    for (let code = 0; code < 3 ** 7; code++) {
      const tally = [0, 0, 0];
      for (let c = code, i = 0; i < 7; i++, c = Math.floor(c / 3)) tally[c % 3]++;
      if (tally.every((t) => t >= 2)) count++;
    }
    return String(count);
  },
  "amc12-r18": () => {
    let good = 0;
    for (let a = 1; a <= 6; a++)
      for (let b = 1; b <= 6; b++)
        for (let c = 1; c <= 6; c++) {
          const s = [a, b, c].sort((x, y) => x - y);
          if (s[2] === s[0] + s[1]) good++;
        }
    return str(q(good, 216));
  },
  "amc12-r19": () => {
    let good = 0;
    for (let mask = 0; mask < 1 << 12; mask++) {
      let ok = true;
      for (let i = 0; i + 2 < 12 && ok; i++) {
        const [x, y, z] = [(mask >> i) & 1, (mask >> (i + 1)) & 1, (mask >> (i + 2)) & 1];
        if (x === y && y === z) ok = false;
      }
      if (ok) good++;
    }
    return str(q(good, 1 << 12));
  },
  // 4 non-attacking rooks on a 6x6 board with the main diagonal blocked: row by row, skip or place.
  "amc12-r20": () => {
    let count = 0;
    const place = (row: number, left: number, usedCols: number) => {
      if (left === 0) return void count++;
      if (row === 6) return;
      place(row + 1, left, usedCols);
      for (let col = 0; col < 6; col++)
        if (col !== row && !(usedCols & (1 << col))) place(row + 1, left - 1, usedCols | (1 << col));
    };
    place(0, 4, 0);
    return String(count);
  },
  "amc12-p01": () => {
    let total = 0;
    for (let k = -100; k <= 100; k++) {
      let roots = 0;
      for (let x = 1; x <= 100; x++) if (x * x - k * x + 24 === 0) roots++;
      if (roots === 2) total += k;
    }
    return String(total);
  },
  "amc12-p02": () => {
    const a: bigint[] = [2n, 7n];
    while (a.length < 2026) a.push(a[a.length - 1] - a[a.length - 2]);
    return String(a.reduce((s, v) => s + v, 0n));
  },
  // Meshed gears pass equal teeth per minute; B and C share an axle.
  "amc12-p03": () => {
    const found: Q[] = [];
    for (let b = 1; b <= 1000; b++) {
      if (b * 36 !== 150 * 24) continue;
      const c = b;
      for (let d = 1; d <= 1000; d++) if (d * 50 === c * 20) found.push(q(d));
    }
    return only(found);
  },
  "amc12-p04": () => {
    const [x, y, z] = cramer(
      [
        [q(1), q(2), q(3)],
        [q(2), q(3), q(1)],
        [q(3), q(1), q(2)],
      ],
      [q(20), q(13), q(15)],
    );
    return str(mul(mul(x, y), z));
  },
  // 30*31 - 29*30 + 28*29 - ... + 2*3 - 1*2: k(k+1) gets + for even k, - for odd k.
  "amc12-p05": () => {
    let total = 0;
    for (let k = 30; k >= 1; k--) total += (k % 2 === 0 ? 1 : -1) * k * (k + 1);
    return String(total);
  },
  // Overhang o = i/100, height h = sqrt(169 - o^2) exact; diagonal (o + 11)^2 + h^2 = 400.
  "amc12-p06": () => {
    const found: Q[] = [];
    for (let i = 1; i < 1300; i++) {
      const o = q(i, 100);
      const h = qsqrt(sub(q(169), mul(o, o)));
      if (!h) continue;
      const run = add(o, q(11));
      if (eq(add(mul(run, run), mul(h, h)), q(400))) found.push(mul(div(add(q(22), mul(q(2), o)), q(2)), h));
    }
    return only(found);
  },
  // k = i/100: triangle (1,2), (7,10), (k,4) has area 15.
  "amc12-p07": () => {
    let total = q(0);
    let hits = 0;
    for (let i = -10_000; i <= 10_000; i++) {
      const c = cross2([q(1), q(2)], [q(7), q(10)], [q(i, 100), q(4)]);
      if (eq(q(babs(c[0]), c[1] * 2n), q(15))) {
        total = add(total, q(i, 100));
        hits++;
      }
    }
    expect(hits).toBe(2);
    return str(total);
  },
  // Regular hexagon with side 2; y measured in units of sqrt3 (a uniform scale keeps area ratios).
  // M is the midpoint of DE; area of ABCM over the hexagon.
  "amc12-p08": () => {
    const H = [
      [2, 0],
      [1, 1],
      [-1, 1],
      [-2, 0],
      [-1, -1],
      [1, -1],
    ].map(([x, y]) => [q(x), q(y)]);
    const M = [div(add(H[3][0], H[4][0]), q(2)), div(add(H[3][1], H[4][1]), q(2))];
    return str(div(shoelace([H[0], H[1], H[2], M]), shoelace(H)));
  },
  // A(0,0), B(10,0), C(9,12). Bisector direction = unit(AB) + unit(AC); D on BC; P = AD ∩ (B to midpoint of AC).
  "amc12-p09": () => {
    const A = [q(0), q(0)];
    const B = [q(10), q(0)];
    const C = [q(9), q(12)];
    const len = (P: Q[]) => qsqrt(add(mul(P[0], P[0]), mul(P[1], P[1])))!;
    const [ab, ac] = [len(B), len(C)];
    const dir = [add(div(B[0], ab), div(C[0], ac)), add(div(B[1], ab), div(C[1], ac))];
    // t * dir = B + s(C - B)
    const [t] = cramer(
      [
        [dir[0], sub(B[0], C[0])],
        [dir[1], sub(B[1], C[1])],
      ],
      [B[0], B[1]],
    );
    const D = [mul(t, dir[0]), mul(t, dir[1])];
    const M = [div(C[0], q(2)), div(C[1], q(2))];
    // u * D = B + v(M - B)
    const [u] = cramer(
      [
        [D[0], sub(B[0], M[0])],
        [D[1], sub(B[1], M[1])],
      ],
      [B[0], B[1]],
    );
    const P = [mul(u, D[0]), mul(u, D[1])];
    return str(shoelace([A, B, P]));
  },
  // c = i/10. Foot of the perpendicular is (3c/25, 4c/25); move t along the unit direction (-4/5, 3/5).
  // The point is on the circle when |foot|^2 + t^2 = 25, so the chord squared is 4t^2.
  "amc12-p10": () => {
    let total = q(0);
    let hits = 0;
    for (let i = -500; i <= 500; i++) {
      const c = q(i, 10);
      const foot = [mul(q(3, 25), c), mul(q(4, 25), c)];
      const t2 = sub(q(25), add(mul(foot[0], foot[0]), mul(foot[1], foot[1])));
      if (t2[0] > 0n && eq(mul(q(4), t2), q(64))) {
        total = add(total, mul(c, c));
        hits++;
      }
    }
    expect(hits).toBe(2);
    return str(total);
  },
  "amc12-p11": () => {
    let total = 0;
    for (let a = 0; a <= 9; a++) for (let b = 0; b <= 9; b++) {
      const n = 7000 + 100 * a + 20 + b;
      if (n % 36 === 0) total += n;
    }
    return String(total);
  },
  "amc12-p12": () => {
    let count = 0;
    for (let d = 1; d <= 10800; d++) if (10800 % d === 0 && d % 6 === 0) count++;
    return String(count);
  },
  "amc12-p13": () => {
    let count = 0;
    for (let n = 1; n <= 500; n++) if (gcd(n, 360) === 12) count++;
    return String(count);
  },
  "amc12-p14": () => {
    let sum = 0n;
    for (let n = 1n; n <= 100_000n; n++) {
      const v = n * n + 19n * n + 1n;
      const r = isqrt(v);
      if (r * r === v) sum += n;
    }
    return String(sum);
  },
  "amc12-p15": () => {
    for (let n = 1; ; n++) if (digits(n).reduce((p, v) => p * v, 1) === 2240) return String(n);
  },
  "amc12-p16": () => {
    const letters = ["A", "B", "C", "D", "E"];
    const vowel = (ch: string) => ch === "A" || ch === "E";
    let count = 0;
    for (const a of letters)
      for (const b of letters)
        for (const c of letters)
          for (const d of letters)
            if (vowel(a) && vowel(d) && a !== b && b !== c && c !== d) count++;
    return String(count);
  },
  "amc12-p17": () => {
    let good = 0;
    for (let ana = 1; ana <= 6; ana++) for (let ben = 1; ben <= 8; ben++) if (ben >= 2 * ana) good++;
    return str(q(good, 48));
  },
  // Every roll sequence that first reaches a total of 4 or more, weighted by (1/6)^length.
  "amc12-p18": () => {
    let expected = q(0);
    let mass = q(0);
    const roll = (total: number, len: number) => {
      if (total >= 4) {
        const p = q(1n, 6n ** BigInt(len));
        expected = add(expected, mul(q(len), p));
        mass = add(mass, p);
        return;
      }
      for (let f = 1; f <= 6; f++) roll(total + f, len + 1);
    };
    roll(0, 0);
    expect(str(mass)).toBe("1");
    return str(expected);
  },
  // Bit 3r + c is the cell in row r, column c.
  "amc12-p19": () => {
    let count = 0;
    for (let m = 0; m < 512; m++) {
      const black = (r: number, c: number) => ((m >> (3 * r + c)) & 1) === 1;
      let ok = true;
      for (let r = 0; r < 3; r++) {
        if (!black(r, 0) && !black(r, 1) && !black(r, 2)) ok = false;
        for (let c = 0; c < 3; c++) {
          if (c < 2 && black(r, c) && black(r, c + 1)) ok = false;
          if (r < 2 && black(r, c) && black(r + 1, c)) ok = false;
        }
      }
      if (ok) count++;
    }
    return String(count);
  },
  "amc12-p20": () => {
    let count = 0;
    for (let a = 1; a <= 4; a++)
      for (let b = 1; b <= 4; b++)
        for (let c = 1; c <= 4; c++)
          for (let d = 1; d <= 4; d++) if (a + b + c + d === 10) count++;
    return String(count);
  },
};

describe("math-amc12-v1.json answers are recomputed from scratch", () => {
  const drafts = JSON.parse(readFileSync(FILE, "utf8")) as Draft[];

  test("every draft has a solver and every solver has a draft", () => {
    expect(Object.keys(SOLVERS).sort()).toEqual(drafts.map((d) => d.id).sort());
  });

  for (const d of drafts) {
    test(d.id, () => {
      const solve = SOLVERS[d.id];
      expect(solve, `solver for ${d.id}`).toBeTypeOf("function");
      expect(normalizeAnswer(solve())).toBe(normalizeAnswer(d.answer));
    });
  }
});
