// A nonogram (paint-by-numbers) solver for make.fun's nonogram-solver-01 bounty.
//
// Strategy, in order of cost:
//   1. Exact single-line propagation. For a row or column we count, in O(blocks x length), how many
//      completions it has and how many of them fill each cell; a cell filled in every completion is
//      filled, a cell filled in none is empty. The counts come from a forward and a backward
//      reachability DP, so the deduction is exactly what the line alone implies, and a dirty queue
//      keeps a change from re-solving more than the lines it touches.
//   2. Branch and bound. When propagation stalls, pick the line with the fewest completions (the
//      tightest constraint in the puzzle) and, inside it, the cell nearest a coin flip; try the
//      likelier value first. A line with no completion at all is a contradiction.
//
// The work a puzzle may spend is counted in DP operations, never in wall-clock time, so two runs on the
// same input do exactly the same thing and produce the same answer byte for byte.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILL = 1;
const EMPTY = 2;

const MAXN = 96;
const MAXK = 64;
/** Counts saturate here: below it they are exact, and a deduction is only made from an exact one. */
const CAP = 1e12;

// ---------------------------------------------------------------- scratch (one line at a time)

const canEmpty = new Uint8Array(MAXN);
const prefFilled = new Int32Array(MAXN + 1); // cells known filled in [0,p)
const prefEmpty = new Int32Array(MAXN + 1); // cells known empty in [0,p)
const gPre = new Uint8Array(MAXN + 1); // every cell of [0,p) may be empty
const hSuf = new Uint8Array(MAXN + 1); // every cell of [p,n) may be empty

const fC = new Float64Array((MAXK + 1) * (MAXN + 1)); // completions of blocks 0..i-1 in [0,p)
const bC = new Float64Array((MAXK + 1) * (MAXN + 1)); // completions of blocks i..k-1 in [p,n)
const diff = new Float64Array(MAXN + 2);
const covCell = new Int32Array(MAXN);
const changedPos = new Int32Array(MAXN);

let lastTotal = 0; // completions of the last solved line
let changedCount = 0;

// ---------------------------------------------------------------- grid

let W = 0;
let H = 0;
let st = new Uint8Array(0); // W*H, row major
let stT = new Uint8Array(0); // H*W, column major
let rowClue: Int32Array[] = [];
let colClue: Int32Array[] = [];
let rowPat = new Int32Array(0); // completions of each row at its last solve
let colPat = new Int32Array(0); // completions of each column at its last solve

let queue = new Int32Array(1); // ring buffer of line ids: 0..H-1 rows, H..H+W-1 columns
let inQueue = new Uint8Array(0);
let qCap = 1;
let qHead = 0;
let qTail = 0;
let work = 0;
let budget = 0;
let abortFlag = false;

function markLine(id: number): void {
  if (inQueue[id] === 0) {
    inQueue[id] = 1;
    queue[qTail] = id;
    qTail = qTail + 1 === qCap ? 0 : qTail + 1;
  }
}

function clearQueue(): void {
  qHead = 0;
  qTail = 0;
  inQueue.fill(0);
}

function setCell(idx: number, val: number): void {
  const y = (idx / W) | 0;
  const x = idx - y * W;
  st[idx] = val;
  stT[x * H + y] = val;
  markLine(y);
  markLine(H + x);
}

// ---------------------------------------------------------------- one line, exactly

/** Solve one line of `n` cells against `clue`. Returns -1 on a contradiction, else the number of
 *  completions (capped). With `apply`, deductions are written into `cells` and the changed positions
 *  are left in changedPos/changedCount. With `wantCov`, covCell takes the number of completions
 *  filling each cell and lastTotal the number of completions. */
function lineSolve(clue: Int32Array, cells: Uint8Array, n: number, apply: boolean, wantCov: boolean): number {
  work += 8 + (clue.length + 1) * (n + 1);
  const k = clue.length;
  const S = n + 1;

  prefFilled[0] = 0;
  prefEmpty[0] = 0;
  for (let p = 0; p < n; p++) {
    const v = cells[p]!;
    canEmpty[p] = v === FILL ? 0 : 1;
    prefFilled[p + 1] = prefFilled[p]! + (v === FILL ? 1 : 0);
    prefEmpty[p + 1] = prefEmpty[p]! + (v === EMPTY ? 1 : 0);
  }

  gPre[0] = 1;
  for (let p = 1; p <= n; p++) gPre[p] = gPre[p - 1] === 1 && canEmpty[p - 1] === 1 ? 1 : 0;
  hSuf[n] = 1;
  for (let p = n - 1; p >= 0; p--) hSuf[p] = hSuf[p + 1] === 1 && canEmpty[p] === 1 ? 1 : 0;

  changedCount = 0;
  if (k === 0) {
    if (prefFilled[n] !== 0) return -1;
    if (apply) {
      for (let p = 0; p < n; p++) {
        if (cells[p] !== EMPTY) {
          cells[p] = EMPTY;
          changedPos[changedCount++] = p;
        }
      }
    }
    if (wantCov) {
      for (let p = 0; p < n; p++) covCell[p] = 0;
      lastTotal = 1;
    }
    return 1;
  }

  // forward: fC[i][p] = completions of blocks 0..i-1 inside [0,p), every cell of [0,p) accounted for
  for (let p = 0; p <= n; p++) fC[p] = gPre[p]!;
  for (let i = 1; i <= k; i++) {
    const L = clue[i - 1]!;
    const off = i * S;
    const prev = off - S;
    for (let p = 0; p <= n; p++) {
      let v = 0;
      if (p >= 1 && canEmpty[p - 1] === 1) v += fC[off + p - 1]!;
      const s = p - L;
      if (s >= 0 && prefEmpty[p] === prefEmpty[s]) {
        if (s === 0) {
          if (i === 1) v += 1;
        } else if (canEmpty[s - 1] === 1) {
          v += fC[prev + s - 1]!;
        }
      }
      fC[off + p] = v > CAP ? CAP : v;
    }
  }

  const patterns = fC[k * S + n]!;
  if (patterns <= 0) return -1;

  // backward: bC[i][p] = completions of blocks i..k-1 inside [p,n), every cell of [p,n) accounted for
  for (let p = 0; p <= n; p++) bC[k * S + p] = hSuf[p]!;
  for (let i = k - 1; i >= 0; i--) {
    const L = clue[i]!;
    const off = i * S;
    const next = off + S;
    for (let p = n; p >= 0; p--) {
      let v = 0;
      if (p < n && canEmpty[p] === 1) v += bC[off + p + 1]!;
      const e = p + L;
      if (e <= n && prefEmpty[e] === prefEmpty[p]) {
        if (e === n) {
          if (i === k - 1) v += 1;
        } else if (canEmpty[e] === 1) {
          v += bC[next + e + 1]!;
        }
      }
      bC[off + p] = v > CAP ? CAP : v;
    }
  }

  // Each placement of block i at s, weighted by the completions it admits on either side, contributes
  // that weight to every cell it fills: a difference array then gives, per cell, the number of
  // completions filling it.
  for (let c = 0; c <= n; c++) diff[c] = 0;
  for (let i = 0; i < k; i++) {
    const L = clue[i]!;
    const off = i * S;
    const next = off + S;
    const limit = n - L;
    for (let s = 0; s <= limit; s++) {
      const e = s + L;
      if (prefEmpty[e] !== prefEmpty[s]) continue;
      let left = 0;
      if (s === 0) {
        if (i === 0) left = 1;
      } else if (canEmpty[s - 1] === 1) {
        left = fC[off + s - 1]!;
      }
      if (left === 0) continue;
      let right = 0;
      if (e === n) {
        if (i === k - 1) right = 1;
      } else if (canEmpty[e] === 1) {
        right = bC[next + e + 1]!;
      }
      if (right === 0) continue;
      let w = left * right;
      if (w > CAP) w = CAP;
      diff[s] += w;
      diff[e] -= w;
    }
  }

  if (wantCov) lastTotal = patterns;

  changedCount = 0;
  let run = 0;
  for (let c = 0; c < n; c++) {
    run += diff[c]!;
    if (run > CAP) run = CAP;
    if (wantCov) covCell[c] = run;
    const v = cells[c];
    if (v !== 0 || !apply) continue;
    if (run <= 0) {
      cells[c] = EMPTY;
      changedPos[changedCount++] = c;
    } else if (patterns < CAP && run >= patterns) {
      cells[c] = FILL;
      changedPos[changedCount++] = c;
    }
  }
  return patterns;
}

// ---------------------------------------------------------------- propagation

function propagate(): boolean {
  while (qHead !== qTail) {
    const id = queue[qHead]!;
    qHead = qHead + 1 === qCap ? 0 : qHead + 1;
    inQueue[id] = 0;
    if (id < H) {
      const y = id;
      const cells = st.subarray(y * W, y * W + W);
      const p = lineSolve(rowClue[y]!, cells, W, true, false);
      if (p < 0) {
        clearQueue();
        return false;
      }
      rowPat[y] = p;
      for (let j = 0; j < changedCount; j++) {
        const x = changedPos[j]!;
        stT[x * H + y] = cells[x]!;
        markLine(H + x);
      }
    } else {
      const x = id - H;
      const cells = stT.subarray(x * H, x * H + H);
      const p = lineSolve(colClue[x]!, cells, H, true, false);
      if (p < 0) {
        clearQueue();
        return false;
      }
      colPat[x] = p;
      for (let j = 0; j < changedCount; j++) {
        const y = changedPos[j]!;
        st[y * W + x] = cells[y]!;
        markLine(y);
      }
    }
    if (work > budget) {
      abortFlag = true;
      clearQueue();
      return false;
    }
  }
  qHead = 0;
  qTail = 0;
  return true;
}

// ---------------------------------------------------------------- search

function isSolved(): boolean {
  for (let i = 0; i < st.length; i++) if (st[i] === 0) return false;
  return true;
}

function pickDecision(): { cell: number; first: number } {
  // the tightest line: fewest completions
  let bestId = -1;
  let bestPat = 0x7fffffff;
  for (let y = 0; y < H; y++) {
    if (rowPat[y]! >= bestPat) continue;
    const base = y * W;
    let unknown = 0;
    for (let x = 0; x < W; x++) if (st[base + x] === 0) unknown = 1;
    if (unknown === 1) {
      bestPat = rowPat[y]!;
      bestId = y;
    }
  }
  for (let x = 0; x < W; x++) {
    if (colPat[x]! >= bestPat) continue;
    let unknown = 0;
    for (let y = 0; y < H; y++) if (stT[x * H + y] === 0) unknown = 1;
    if (unknown === 1) {
      bestPat = colPat[x]!;
      bestId = H + x;
    }
  }
  if (bestId < 0) return { cell: 0, first: FILL };

  const row = bestId < H;
  const n = row ? W : H;
  const base = row ? bestId * W : (bestId - H) * H;
  const cells = row ? st.subarray(base, base + W) : stT.subarray(base, base + H);
  lineSolve(row ? rowClue[bestId]! : colClue[bestId - H]!, cells, n, false, true);
  const total = lastTotal > 0 ? lastTotal : 1;
  let p = -1;
  let score = 2;
  let prob = 0.5;
  for (let c = 0; c < n; c++) {
    if (cells[c] !== 0) continue;
    const r = covCell[c]! / total;
    const s = r > 0.5 ? r - 0.5 : 0.5 - r;
    if (s < score) {
      score = s;
      p = c;
      prob = r;
    }
  }
  if (p < 0) p = 0;
  const cell = row ? base + p : p * W + (bestId - H);
  return { cell, first: prob >= 0.5 ? FILL : EMPTY };
}

interface Frame {
  snap: Uint8Array;
  snapT: Uint8Array;
  cell: number;
  first: number;
  stage: number;
}

function solveGrid(): boolean {
  clearQueue();
  for (let y = 0; y < H; y++) markLine(y);
  for (let x = 0; x < W; x++) markLine(H + x);
  if (!propagate()) return false;

  const frames: Frame[] = [];
  for (;;) {
    if (isSolved()) return true;
    const d = pickDecision();
    frames.push({ snap: st.slice(), snapT: stT.slice(), cell: d.cell, first: d.first, stage: 0 });
    setCell(d.cell, d.first);
    let ok = propagate();
    while (!ok) {
      if (abortFlag) return false;
      if (frames.length === 0) return false;
      const f = frames[frames.length - 1]!;
      if (f.stage === 0) {
        f.stage = 1;
        st.set(f.snap);
        stT.set(f.snapT);
        clearQueue();
        setCell(f.cell, f.first === FILL ? EMPTY : FILL);
        ok = propagate();
      } else {
        frames.pop();
      }
    }
  }
}

// ---------------------------------------------------------------- input and output

function readPuzzle(text: string): { w: number; h: number; rows: Int32Array[]; cols: Int32Array[] } {
  const lines = text.split('\n');
  const head = (lines[0] ?? '').trim().split(/\s+/);
  const w = Number(head[0]);
  const h = Number(head[1]);
  const clue = (line: string | undefined): Int32Array => {
    const t = (line ?? '0').trim();
    if (t === '0' || t === '') return new Int32Array(0);
    const parts = t.split(/\s+/);
    const out = new Int32Array(parts.length);
    for (let i = 0; i < parts.length; i++) out[i] = Number(parts[i]);
    return out;
  };
  const rows: Int32Array[] = [];
  for (let y = 0; y < h; y++) rows.push(clue(lines[1 + y]));
  const cols: Int32Array[] = [];
  for (let x = 0; x < w; x++) cols.push(clue(lines[1 + h + x]));
  return { w, h, rows, cols };
}

/** Work is counted in DP operations (a line of n cells with k blocks costs (k+1)(n+1)), so one number
 *  tracks the clock across puzzle sizes. The set has one wall for all ten instances: these budgets are
 *  a share of a total that keeps the slowest set well inside it, and each instance's budget is also
 *  capped by what the set has left. */
const SET_BUDGET = 1000000000; // DP operations for the whole set
function budgetFor(w: number, h: number): number {
  const side = w > h ? w : h;
  if (side <= 35) return 40000000;
  if (side <= 55) return 220000000;
  return 100000000;
}

function main(): void {
  const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(IN).sort();
  let left = SET_BUDGET;
  for (const id of ids) {
    const text = readFileSync(join(IN, id, 'puzzle.txt'), 'utf8');
    const p = readPuzzle(text);
    W = p.w;
    H = p.h;
    st = new Uint8Array(W * H);
    stT = new Uint8Array(W * H);
    rowClue = p.rows;
    colClue = p.cols;
    rowPat = new Int32Array(H).fill(1);
    colPat = new Int32Array(W).fill(1);
    qCap = H + W + 1;
    queue = new Int32Array(qCap);
    inQueue = new Uint8Array(H + W);
    work = 0;
    budget = Math.min(budgetFor(W, H), left > 20000000 ? left : 20000000);
    abortFlag = false;

    // A puzzle outside the scratch sizes (a set is drawn at 15..70 a side) cannot be reasoned about
    // here; answer it anyway, in the right shape, so the set keeps its shape for the others.
    let fits = W <= MAXN - 1 && H <= MAXN - 1;
    for (const c of rowClue) if (c.length > MAXK) fits = false;
    for (const c of colClue) if (c.length > MAXK) fits = false;

    let solved = false;
    if (fits) {
      try {
        solved = solveGrid();
      } catch {
        solved = false;
      }
    }

    const rows: string[] = [];
    for (let y = 0; y < H; y++) {
      let line = '';
      for (let x = 0; x < W; x++) line += st[y * W + x] === FILL ? '#' : '.';
      rows.push(line);
    }
    left -= work;
    mkdirSync(join(OUT, id), { recursive: true });
    writeFileSync(join(OUT, id, 'solution.txt'), rows.join('\n') + '\n');
    if (process.env.MAKEFUN_VERBOSE === '1') {
      process.stderr.write(`${id} ${W}x${H} solved=${solved} work=${work}/${budget}\n`);
    }
  }
}

main();
