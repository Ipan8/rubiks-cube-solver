// DEEP-PHASE — a Rubik's Cube solver built from first principles.
// Two-phase (Kociemba-style) search, written from scratch:
//  - cubie model (cp/co/ep/eo) with the standard face-turn definitions
//  - coordinates: corner twist (2187), edge flip (2048), UD-slice (495),
//    corner perm (40320), UD-edge perm (40320), slice perm (24)
//  - every move table and pruning table is COMPUTED at start-up by BFS
//    over the coordinates (no shipped tables, no copied solver code)
//  - phase 1: IDA* to the G1 subgroup from several starting solutions
//    (multi-start), phase 2: IDA* inside G1 with a node budget
//    (never wall-clock, so two runs are byte-identical)
//  - move compression at the end (merge/cancel adjacent same-face turns)
// Usage (grader): node /bot/main.ts  reads /input/<id>/cube.txt,
// writes /output/<id>/solution.txt for all 10 cubes in one run.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces in Kociemba order. A move number is face*3+power (0 quarter turn
// clockwise seen looking at the face, 1 half turn, 2 counter-clockwise).
const FACES = 'URFDLB';
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);

// One clockwise quarter turn of each face, as cubie permutation +
// orientation delta. cp[to] = corner that moves into position `to`,
// co[to] = orientation added there; same for edges. These six tables ARE
// the definition of what a face turn does (the puzzle's geometry).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Facelet layout of the 54-letter string (Kociemba order U,R,F,D,L,B).
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube: cp/co (8 corners), ep/eo (12 edges). Identity when omitted.
function newCube(cp, co, ep, eo) {
  return {
    cp: cp ? cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7],
    co: co ? co.slice() : [0, 0, 0, 0, 0, 0, 0, 0],
    ep: ep ? ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: eo ? eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCube(c) { return newCube(c.cp, c.co, c.ep, c.eo); }
// Apply one quarter turn of face `face` (0..5) to cube c, in place.
function quarterTurn(c, face) {
  const m = BASIC[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + m.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + m.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}
// Apply move number m (0..17) to cube c, in place.
function applyMove(c, m) {
  const face = (m / 3) | 0, times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
  return c;
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
// Parse a 54-letter facelet string into a cube, or null if invalid.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = newCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) { CNK.push([]); for (let k = 0; k <= 12; k++) CNK[n].push(k === 0 || k === n ? 1 : (k > n ? 0 : 0)); }
for (let n = 0; n <= 12; n++) for (let k = 1; k < n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];

// Corner twist: base-3 number of co[0..6] (co[7] fixed by sum%3==0).
function twistOf(c) { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i]; return t; }
function twistToCo(t) {
  const co = [0, 0, 0, 0, 0, 0, 0, 0]; let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
// Edge flip: bits of eo[0..10] (eo[11] fixed by parity).
function flipOf(c) { let v = 0; for (let i = 10; i >= 0; i--) v = v * 2 + c.eo[i]; return v; }
function flipToEo(v) {
  const eo = new Array(12).fill(0); let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; v = (v / 2) | 0; s += eo[i]; }
  eo[11] = s % 2;
  return eo;
}
// UD-slice coordinate: combination rank of the 4 positions holding the
// middle-slice edges (cubies FR,FL,BL,BR = ep values 8..11). The rank uses
// reversed positions q = 11 - pos, so the solved cube (slice edges at
// positions 8..11, i.e. q = 3,2,1,0) has rank 0.
function sliceOf(c) {
  let rank = 0, k = 4;
  for (let q = 11; q >= 0; q--) {
    if (c.ep[11 - q] >= 8) { rank += CNK[q][k]; k--; if (k === 0) break; }
  }
  return rank;
}
function sliceToEp(s) {
  // Decode combination rank -> set of 4 positions, build an ep with slice
  // edges at those positions and the other 8 edges in order elsewhere.
  const posSet = new Set();
  let k = 4;
  for (let q = 11; q >= 0 && k > 0; q--) {
    if (s >= CNK[q][k]) { s -= CNK[q][k]; posSet.add(11 - q); k--; }
  }
  const ep = new Array(12);
  let sliceCubie = 8, otherCubie = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (posSet.has(pos)) ep[pos] = sliceCubie++;
    else { while (otherCubie >= 8) otherCubie++; ep[pos] = otherCubie++; }
  }
  return ep;
}
// Factorial-rank permutation (Lehmer code) for arrays of distinct values.
function permRank(p) {
  let r = 0;
  for (let i = 0; i < p.length - 1; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    r += smaller * FACT[p.length - 1 - i];
  }
  return r;
}
function permUnrank(r, n) {
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  const p = [];
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const idx = (r / f) | 0; r -= idx * f; p.push(avail.splice(idx, 1)[0]); }
  return p;
}
function cornerPermOf(c) { return permRank(c.cp); }
function udEdgePermOf(c) { return permRank(c.ep.slice(0, 8)); } // ep[0..7] hold UD edges in G1
function slicePermOf(c) { return permRank(c.ep.slice(8, 12).map((v) => v - 8)); }

// ------------------------------------------------------- move + prune tables
// Build a move table for one coordinate by brute force: decode every value,
// put it in a cube, apply each move, encode the result.
function buildCoordMoveTable(n, decode, encode) {
  const tab = new Uint16Array(n * 18);
  for (let v = 0; v < n; v++) {
    const c = decode(v);
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      tab[v * 18 + m] = encode(d);
    }
  }
  return tab;
}
// BFS distances from 0 over a coordinate move table (18 moves or a subset).
function buildPruneTable(n, moveTab, moves) {
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const v = queue[head++];
    const d = dist[v] + 1;
    for (const m of moves) {
      const w = moveTab[v * 18 + m];
      if (dist[w] < 0) { dist[w] = d; queue[tail++] = w; }
    }
  }
  return dist;
}
// Combined two-coordinate BFS (e.g. flip x slice): distance of the pair.
function buildPairPruneTable(nA, nB, moveA, moveB, moves) {
  const n = nA * nB;
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const v = queue[head++];
    const a = (v / nB) | 0, b = v % nB;
    const d = dist[v] + 1;
    for (const m of moves) {
      const w = moveA[a * 18 + m] * nB + moveB[b * 18 + m];
      if (dist[w] < 0) { dist[w] = d; queue[tail++] = w; }
    }
  }
  return dist;
}

const ALL18 = []; for (let m = 0; m < 18; m++) ALL18.push(m);
// Phase-2 moves: U,D quarter/half + R,L,F,B half turns only.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TWIST_M, FLIP_M, SLICE_M, CP_M, EP_M, SP_M;
let TWIST_P, FLIP_P, SLICE_P, FLIPSLICE_P, TWISTSLICE_P, CP_P, EP_P, SP_P, CPSLICE_P, EPSLICE_P;

function buildTables() {
  TWIST_M = buildCoordMoveTable(2187, (t) => newCube(undefined, twistToCo(t)), twistOf);
  FLIP_M = buildCoordMoveTable(2048, (v) => newCube(undefined, undefined, undefined, flipToEo(v)), flipOf);
  SLICE_M = buildCoordMoveTable(495, (s) => newCube(undefined, undefined, sliceToEp(s)), sliceOf);
  CP_M = buildCoordMoveTable(40320, (r) => newCube(permUnrank(r, 8)), cornerPermOf);
  EP_M = buildCoordMoveTable(40320, (r) => {
    const ep = permUnrank(r, 8).concat([8, 9, 10, 11]);
    return newCube(undefined, undefined, ep);
  }, udEdgePermOf);
  SP_M = buildCoordMoveTable(24, (r) => {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permUnrank(r, 4).map((v) => v + 8));
    return newCube(undefined, undefined, ep);
  }, slicePermOf);
  TWIST_P = buildPruneTable(2187, TWIST_M, ALL18);
  FLIP_P = buildPruneTable(2048, FLIP_M, ALL18);
  SLICE_P = buildPruneTable(495, SLICE_M, ALL18);
  FLIPSLICE_P = buildPairPruneTable(2048, 495, FLIP_M, SLICE_M, ALL18);
  TWISTSLICE_P = buildPairPruneTable(2187, 495, TWIST_M, SLICE_M, ALL18);
  CP_P = buildPruneTable(40320, CP_M, P2_MOVES);
  EP_P = buildPruneTable(40320, EP_M, P2_MOVES);
  SP_P = buildPruneTable(24, SP_M, P2_MOVES);
  CPSLICE_P = buildPairPruneTable(40320, 24, CP_M, SP_M, P2_MOVES);
  EPSLICE_P = buildPairPruneTable(40320, 24, EP_M, SP_M, P2_MOVES);
}

function h1(tw, fl, sl) {
  const a = FLIPSLICE_P[fl * 495 + sl];
  const b = TWISTSLICE_P[tw * 495 + sl];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = CPSLICE_P[cp * 24 + sp];
  const b = EPSLICE_P[ep * 24 + sp];
  return a > b ? a : b;
}

// ------------------------------------------------------------------- IDA*
// Node-budget object shared by the searches of one cube (deterministic:
// the budget is a count of visited nodes, never wall-clock time).
// RUN is the global budget for the whole run (all 10 cubes): it bounds
// the total wall time on any set, however hard, so a run can never hit
// the 60 s wall and score 0. `limit` is a temporary per-call cap.
const RUN = { total: 60000000, used: 0 };
function newBudget(total) { return { total, used: 0, aborted: false, limit: Infinity }; }
function tick(b) {
  b.used++;
  RUN.used++;
  if (b.used > b.total || b.used > b.limit || RUN.used > RUN.total) { b.aborted = true; return true; }
  return false;
}

// Depth-first search for phase 1. State (tw, fl, sl); `moves` is the list
// of allowed move numbers; `depth` moves remain. `path` collects moves.
// `collect` mode gathers up to `want` solutions at exactly this depth;
// otherwise it stops at the first solution. Returns true when the caller
// should stop searching (solution found in single mode, or enough collected,
// or the node budget ran out).
function dfs1(tw, fl, sl, depth, prevFace, path, sols, want, budget) {
  if (budget.aborted) return true;
  if (tick(budget)) return true;
  const h = h1(tw, fl, sl);
  if (h > depth) return false;
  if (depth === 0) {
    if (h === 0) {
      sols.push(path.slice());
      return sols.length >= want;
    }
    return false;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    // Opposite faces commute: only allow them in one order (U before D,
    // R before L, F before B) so the same position is not searched twice.
    if (prevFace >= 0 && ((face + 3) % 6) === prevFace && face < prevFace) continue;
    const ntw = TWIST_M[tw * 18 + m];
    const nfl = FLIP_M[fl * 18 + m];
    const nsl = SLICE_M[sl * 18 + m];
    path.push(m);
    if (dfs1(ntw, nfl, nsl, depth - 1, face, path, sols, want, budget)) return true;
    path.pop();
    if (budget.aborted) return true;
  }
  return false;
}

// Depth-first search for phase 2. State (cp, ep, sp); only P2_MOVES.
function dfs2(cp, ep, sp, depth, prevFace, path, sols, want, budget) {
  if (budget.aborted) return true;
  if (tick(budget)) return true;
  const h = h2(cp, ep, sp);
  if (h > depth) return false;
  if (depth === 0) {
    if (h === 0) {
      sols.push(path.slice());
      return sols.length >= want;
    }
    return false;
  }
  for (let k = 0; k < P2_MOVES.length; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && ((face + 3) % 6) === prevFace && face < prevFace) continue;
    const ncp = CP_M[cp * 18 + m];
    const nep = EP_M[ep * 18 + m];
    const nsp = SP_M[sp * 18 + m];
    path.push(m);
    if (dfs2(ncp, nep, nsp, depth - 1, face, path, sols, want, budget)) return true;
    path.pop();
    if (budget.aborted) return true;
  }
  return false;
}

// Phase-1: iterative deepening from the heuristic lower bound. Returns
// { depth, sols } with up to `want` solutions at the minimal depth, or
// null when the node budget ran out first.
function solvePhase1(tw, fl, sl, want, budget) {
  const h0 = h1(tw, fl, sl);
  for (let depth = h0; depth <= 14; depth++) {
    const sols = [];
    dfs1(tw, fl, sl, depth, -1, [], sols, want, budget);
    if (sols.length > 0) return { depth, sols };
    if (budget.aborted) return null;
  }
  return null;
}

// Enumerate up to `want` phase-1 solutions of exactly `depth` moves whose
// first move is `firstMove` (spreads the search across the whole tree
// instead of collecting clustered solutions in DFS order).
function enumFrom(tw, fl, sl, depth, firstMove, sols, want, budget) {
  const ntw = TWIST_M[tw * 18 + firstMove];
  const nfl = FLIP_M[fl * 18 + firstMove];
  const nsl = SLICE_M[sl * 18 + firstMove];
  dfs1(ntw, nfl, nsl, depth - 1, (firstMove / 3) | 0, [firstMove], sols, want, budget);
}

// Phase-2: iterative deepening from the heuristic lower bound up to
// maxDepth. Returns the first (shortest) solution found, or null.
function solvePhase2(cp, ep, sp, maxDepth, budget) {
  const h0 = h2(cp, ep, sp);
  for (let depth = h0; depth <= maxDepth; depth++) {
    const sols = [];
    dfs2(cp, ep, sp, depth, -1, [], sols, 1, budget);
    if (sols.length > 0) return sols[0];
    if (budget.aborted) return null;
  }
  return null;
}

// Merge adjacent same-face turns: quarter turns add mod 4 (0 = cancel,
// 1 = quarter, 2 = half, 3 = counter-quarter). Repeated until stable.
function compressMoves(moves) {
  let cur = moves.slice();
  for (;;) {
    const out = [];
    let changed = false;
    for (const m of cur) {
      const last = out[out.length - 1];
      if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
        const face = (m / 3) | 0;
        const sum = (((last % 3) + 1) + ((m % 3) + 1)) % 4;
        out.pop();
        changed = true;
        if (sum === 1) out.push(face * 3 + 0);
        else if (sum === 2) out.push(face * 3 + 1);
        else if (sum === 3) out.push(face * 3 + 2);
      } else out.push(m);
    }
    cur = out;
    if (!changed) return cur;
  }
}

// ------------------------------------------------------------- solve one cube
// Node budgets per cube (tuned so 10 cubes fit well inside the 60 s wall).
// Enumeration (phase 1) gets its own small budget; phase 2 gets the rest.
const CUBE_NODE_BUDGET = 20000000;
const ENUM_NODE_BUDGET = 8000000;
// A single phase-2 search never eats more than this: one bad candidate
// (loose heuristic, deep true depth) must not starve all the others.
const P2_CANDIDATE_NODE_CAP = 400000;

function solveCube(cube, id, allowance) {
  const start = cloneCube(cube);
  if (isSolved(start)) return [];
  const tw0 = twistOf(start), fl0 = flipOf(start), sl0 = sliceOf(start);
  // Fair share of the run budget: this cube may spend at most
  // `allowance` nodes in total (enumeration + phase 2 + fallback), so
  // an early cube can never starve the later ones. The allowance is
  // the run budget remaining divided by the cubes left, recomputed
  // per cube in main(), so the last cube gets everything that is left.
  const enumB = newBudget(Math.min(ENUM_NODE_BUDGET, Math.floor(allowance * 0.35)));
  let budget = null;
  let best = null; // best full move list found so far

  const tryCandidate = (p1moves, maxTotal) => {
    const mid = applyMoves(cloneCube(start), p1moves);
    const cp = cornerPermOf(mid), ep = udEdgePermOf(mid), sp = slicePermOf(mid);
    const h = h2(cp, ep, sp);
    const maxD2 = maxTotal === null ? 20 : maxTotal - p1moves.length;
    if (maxD2 < h) return;
    // Per-candidate node cap: a bad candidate aborts cheaply, the
    // shared budget survives for the remaining candidates.
    budget.limit = budget.used + Math.min(P2_CANDIDATE_NODE_CAP, Math.max(0, budget.total - budget.used));
    const p2 = solvePhase2(cp, ep, sp, Math.min(maxD2, 20), budget);
    budget.limit = Infinity;
    // tick() marks the budget aborted on ANY cap hit; only a real
    // exhaustion (per-cube or whole-run) stops the candidate loop.
    if (budget.aborted && budget.used <= budget.total && RUN.used <= RUN.total) budget.aborted = false;
    if (p2) {
      const full = compressMoves(p1moves.concat(p2));
      if (!best || full.length < best.length) best = full;
    }
  };

  // Phase-1 minimal depth, then enumerate many starting solutions
  // (multi-start) at depths d1, d1+1, d1+2: different G1 cubes reach
  // very different phase-2 depths, so diversity is what buys moves.
  const p1 = solvePhase1(tw0, fl0, sl0, 30, enumB);
  if (!p1) return fallbackSolve(start, allowance - enumB.used);
  budget = newBudget(Math.min(CUBE_NODE_BUDGET, Math.max(0, allowance - enumB.used)));
  const cands = [];
  const seenG1 = new Set();
  const addCands = (movesList) => {
    for (const s of movesList) {
      const mid = applyMoves(cloneCube(start), s);
      const cp = cornerPermOf(mid), ep = udEdgePermOf(mid), sp = slicePermOf(mid);
      const key = (cp * 40320 + ep) * 24 + sp;
      if (seenG1.has(key)) continue; // same G1 cube via another sequence
      seenG1.add(key);
      cands.push({ moves: s, bound: s.length + h2(cp, ep, sp) });
    }
  };
  addCands(p1.sols);
  // Plain DFS enumeration (finds the clustered early solutions) plus
  // per-first-move enumeration (spreads across the tree) at depths
  // d1+1..d1+3, so the candidates cover both the obvious and the
  // far-flung G1 cubes.
  if (!enumB.aborted) {
    const sols1 = [];
    dfs1(tw0, fl0, sl0, p1.depth + 1, -1, [], sols1, 100, enumB);
    addCands(sols1);
  }
  if (!enumB.aborted) {
    const sols2 = [];
    dfs1(tw0, fl0, sl0, p1.depth + 2, -1, [], sols2, 100, enumB);
    addCands(sols2);
  }
  for (let extra = 1; extra <= 4 && !enumB.aborted; extra++) {
    for (let m0 = 0; m0 < 18 && !enumB.aborted; m0++) {
      const sols = [];
      enumFrom(tw0, fl0, sl0, p1.depth + extra, m0, sols, 15, enumB);
      addCands(sols);
    }
  }
  // Most promising first: the smallest lower bound sets a tight bar
  // early, which makes every later phase-2 search much cheaper.
  cands.sort((a, b) => a.bound - b.bound);
  for (const cand of cands) {
    if (best && cand.bound >= best.length) continue;
    tryCandidate(cand.moves, best ? best.length - 1 : null);
    if (budget.aborted) break;
  }
  if (best) {
    // Safety: verify the solution really solves the cube before returning.
    const check = applyMoves(cloneCube(start), best);
    if (isSolved(check)) return best;
  }
  return fallbackSolve(start, allowance - enumB.used - budget.used);
}

// Last resort: a generous phase-2 run on the first minimal phase-1
// solution (deep depth, big node budget). Only reached when the bounded
// rounds found nothing; returns [] only if even that fails (never seen).
function fallbackSolve(start, cap) {
  const tw0 = twistOf(start), fl0 = flipOf(start), sl0 = sliceOf(start);
  const fb = newBudget(Math.min(1500000, Math.max(0, cap)));
  const p1 = solvePhase1(tw0, fl0, sl0, 1, fb);
  if (!p1) return [];
  const mid = applyMoves(cloneCube(start), p1.sols[0]);
  const p2 = solvePhase2(cornerPermOf(mid), udEdgePermOf(mid), slicePermOf(mid), 22, fb);
  if (!p2) return [];
  const full = compressMoves(p1.sols[0].concat(p2));
  return isSolved(applyMoves(cloneCube(start), full)) ? full : [];
}

// ---------------------------------------------------------------------- main
function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  for (let idx = 0; idx < ids.length; idx++) {
    const id = ids[idx];
    let moves = [];
    try {
      const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
      const cube = cubeFromFacelets(text);
      if (cube) moves = solveCube(cube, id, Math.floor((RUN.total - RUN.used) / (ids.length - idx)));
    } catch (e) { moves = []; }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}

main();
