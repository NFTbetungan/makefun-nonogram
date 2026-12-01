// Nonogram solver — from scratch.
//
// Reads /input/i001..i010/puzzle.txt and writes /output/<id>/solution.txt
// ('#' filled, '.' empty, one line per row).
//
// Method: exact dynamic-programming line solver (forward and backward
// tables over the clue runs, counting completions) + constraint propagation
// over rows and columns + deterministic depth-first search. The search
// branches on the most constrained line: when a line has few completions
// they are enumerated exactly (a walk over the DP tables) and each is tried
// as a whole; otherwise it falls back to branching on the line's most
// balanced unknown cell. Work is budgeted by node and line-solve counts,
// never by the wall clock, so two executions on the same set write
// identical bytes.
//
// Node 22, standard library only, no network, no clock, no environment.

import fs from "node:fs";
import path from "node:path";

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

// Cap for completion counts inside the line DP. Counts only steer the
// branching heuristic; anything above the cap behaves the same.
const CAP = 1000000000;
// Enumerate a line's completions for branching only while it has at most
// this many; above it, fall back to branching on one cell.
const ENUM_CAP = 32;
// Probing (trying both values of a cell with full propagation) runs at
// search depths up to this one. It is the strongest cheap inference after
// line solving and collapses the search tree on hard instances.
const PROBE_DEPTH = 1;
const PROBE_CANDIDATES = 24;
const PROBE_ROUNDS = 5;
// Deterministic work budgets. The whole set shares one 60 s wall budget,
// so work is capped by counts, never by the clock. Per puzzle the search
// may spend at most MAX_LINE_SOLVES line solves; the whole run at most
// MAX_TOTAL_LINE_SOLVES. A puzzle that exhausts its budget falls back to
// a best-effort guess so the run always finishes and writes every answer.
const MAX_NODES = 20000;
const MAX_LINE_SOLVES = 100000;
const MAX_TOTAL_LINE_SOLVES = 450000;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.split("\n").map((l) => l.trim());
  // Drop trailing blank lines.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const [w, h] = lines[0].split(/\s+/).map(Number);
  const rows = [];
  const cols = [];
  for (let r = 0; r < h; r++) rows.push(parseClue(lines[1 + r]));
  for (let c = 0; c < w; c++) cols.push(parseClue(lines[1 + h + c]));
  return { w, h, rows, cols };
}

function parseClue(line) {
  if (line === undefined || line === "" || line === "0") return [];
  return line.split(/\s+/).map(Number).filter((n) => n > 0);
}

// ---------------------------------------------------------------------------
// Line DP tables
//
// cells: Int8Array of -1 (unknown), 0 (empty), 1 (filled).
// clues: array of run lengths.
//
// Counts, capped at CAP:
//   cF[i][j]: first j runs placed in cells [0, i), cell i-1 empty or i == 0.
//   oF[i][j]: first j runs placed in cells [0, i), run j-1 ends exactly at i.
//   cB[i][j]: runs j..k-1 placed in cells [i, n), cell i empty or i == n.
//   oB[i][j]: runs j..k-1 placed in cells [i, n), run j starts exactly at i.
// A closed prefix/suffix guarantees the one-cell separator next to a run.
// total = cF[n][k] + oF[n][k] is the completion count (0: no completion).
// ---------------------------------------------------------------------------

// Scratch buffers for the line DP, reused across calls (keyed by line
// length and clue count) to avoid allocating megabytes of tables per
// solve. Tables are filled fresh on every call and never retained across
// calls, so reuse is safe.
const tableCache = new Map();
function getScratch(n, k) {
  const key = n + "," + k;
  let s = tableCache.get(key);
  if (s === undefined) {
    const W = k + 1;
    s = {
      cF: new Float64Array((n + 1) * W),
      oF: new Float64Array((n + 1) * W),
      cB: new Float64Array((n + 1) * W),
      oB: new Float64Array((n + 1) * W),
      fillPref: new Int32Array(n + 1),
    };
    tableCache.set(key, s);
  }
  return s;
}

function lineTables(cells, clues) {
  const n = cells.length;
  const k = clues.length;
  const W = k + 1;
  const at = (i, j) => i * W + j;

  const s = getScratch(n, k);
  const { cF, oF, cB, oB, fillPref } = s;
  cF.fill(0);
  oF.fill(0);
  cB.fill(0);
  oB.fill(0);
  fillPref[0] = 0;
  for (let i = 0; i < n; i++) fillPref[i + 1] = fillPref[i] + (cells[i] !== 0 ? 1 : 0);
  const rangeFillable = (a, b) => fillPref[b] - fillPref[a] === b - a;

  cF[at(0, 0)] = 1;
  for (let i = 1; i <= n; i++) {
    const emptyOk = cells[i - 1] !== 1;
    if (emptyOk) cF[at(i, 0)] = cF[at(i - 1, 0)];
    for (let j = 1; j <= k; j++) {
      const c = clues[j - 1];
      if (emptyOk) cF[at(i, j)] = Math.min(CAP, cF[at(i - 1, j)] + oF[at(i - 1, j)]);
      if (i >= c && rangeFillable(i - c, i)) oF[at(i, j)] = cF[at(i - c, j - 1)];
    }
  }
  const total = Math.min(CAP, cF[at(n, k)] + oF[at(n, k)]);

  cB[at(n, k)] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const emptyOk = cells[i] !== 1;
    if (emptyOk) cB[at(i, k)] = cB[at(i + 1, k)];
    for (let j = k - 1; j >= 0; j--) {
      const c = clues[j];
      if (emptyOk) cB[at(i, j)] = Math.min(CAP, cB[at(i + 1, j)] + oB[at(i + 1, j)]);
      if (i + c <= n && rangeFillable(i, i + c)) oB[at(i, j)] = cB[at(i + c, j + 1)];
    }
  }

  return { n, k, W, at, cF, oF, cB, oB, total, rangeFillable };
}

// Per-cell possibilities from the tables. Returns null when the line has
// no completion, else { canFill, canEmpty, total }.
function solveLine(cells, clues) {
  const t = lineTables(cells, clues);
  if (t.total === 0) return null;
  const { n, k, at, cF, oF, cB } = t;

  const canEmpty = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (cells[p] === 1) continue; // a known filled cell cannot be empty
    for (let j = 0; j <= k; j++) {
      const before = cF[at(p, j)] + oF[at(p, j)];
      const after = cB[at(p + 1, j)] + t.oB[at(p + 1, j)];
      if (before > 0 && after > 0) {
        canEmpty[p] = 1;
        break;
      }
    }
  }

  // Filled: mark every cell covered by some placeable run with a
  // difference array (O(n*k) instead of O(n*k*run)).
  const canFill = new Uint8Array(n);
  const diff = new Int32Array(n + 1);
  for (let j = 0; j < k; j++) {
    const c = clues[j];
    for (let s = 0; s + c <= n; s++) {
      if (cF[at(s, j)] > 0 && t.rangeFillable(s, s + c) && cB[at(s + c, j + 1)] > 0) {
        diff[s]++;
        diff[s + c]--;
      }
    }
  }
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += diff[p];
    if (run > 0 && cells[p] !== 0) canFill[p] = 1; // known empty stays empty
  }
  return { canFill, canEmpty, total: t.total };
}

// Completion counts per cell value, for cell branching. Same tables as
// solveLine; returns { fill: Float64Array, empty: Float64Array }.
function lineValueCounts(cells, clues) {
  const t = lineTables(cells, clues);
  const { n, k, at, cF, oF, cB, oB } = t;
  const fill = new Float64Array(n);
  const empty = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    if (cells[p] === 1) {
      empty[p] = 0;
    } else {
      let e = 0;
      for (let j = 0; j <= k; j++) {
        const before = cF[at(p, j)] + oF[at(p, j)];
        const after = cB[at(p + 1, j)] + oB[at(p + 1, j)];
        if (before > 0 && after > 0) e = Math.min(CAP, e + before * after);
      }
      empty[p] = e;
    }
    if (cells[p] === 0) {
      fill[p] = 0;
      continue;
    }
    let f = 0;
    for (let j = 0; j < k; j++) {
      const c = clues[j];
      const sMin = Math.max(0, p - c + 1);
      const sMax = Math.min(p, n - c);
      for (let s = sMin; s <= sMax; s++) {
        if (cF[at(s, j)] > 0 && t.rangeFillable(s, s + c) && cB[at(s + c, j + 1)] > 0) {
          f = Math.min(CAP, f + cF[at(s, j)] * cB[at(s + c, j + 1)]);
        }
      }
    }
    fill[p] = f;
  }
  return { fill, empty };
}

// Enumerate every completion of a line, in a fixed order, when there are
// at most cap of them. A completion is a path through the DP tables:
// closed states C(i, j) (prefix done, cell i-1 empty or i == 0) and open
// states O(i, j) (run j-1 ends exactly at i). Returns null when the line
// has 0 or more than cap completions.
function enumerateLine(cells, clues, cap) {
  const t = lineTables(cells, clues);
  const { n, k, at, cB } = t;
  if (t.total === 0 || t.total > cap) return null;

  const liveC = (i, j) => cB[at(i, j)] + t.oB[at(i, j)] > 0;
  const liveO = (i, j) =>
    j === k ? cB[at(i, k)] > 0 : i < n && cells[i] !== 1 && liveC(i + 1, j);

  const results = [];
  const cur = new Int8Array(n); // all empty; run edges overwrite with 1

  function dfs(i, j, closed) {
    if (results.length >= cap) return;
    if (j === k) {
      // All runs placed; the rest must be empty.
      if (i === n) {
        results.push(Int8Array.from(cur));
        return;
      }
      if (cells[i] !== 1) {
        cur[i] = 0;
        dfs(i + 1, j, true);
      }
      return;
    }
    if (closed) {
      // Run edge first: place run j at [i, i+c).
      const c = clues[j];
      if (i + c <= n && t.rangeFillable(i, i + c) && liveO(i + c, j + 1)) {
        for (let p = i; p < i + c; p++) cur[p] = 1;
        dfs(i + c, j + 1, false);
        for (let p = i; p < i + c; p++) cur[p] = 0;
        if (results.length >= cap) return;
      }
      // Empty edge.
      if (i < n && cells[i] !== 1 && liveC(i + 1, j)) {
        cur[i] = 0;
        dfs(i + 1, j, true);
      }
    } else {
      // Open state: the separator cell must be empty.
      if (i < n && cells[i] !== 1 && liveC(i + 1, j)) {
        cur[i] = 0;
        dfs(i + 1, j, true);
      }
    }
  }

  dfs(0, 0, true);
  return results;
}

// ---------------------------------------------------------------------------
// Propagation over the whole grid
// ---------------------------------------------------------------------------

function getRow(grid, w, r) {
  const line = new Int8Array(w);
  for (let c = 0; c < w; c++) line[c] = grid[r * w + c];
  return line;
}

function getCol(grid, w, h, c) {
  const line = new Int8Array(h);
  for (let r = 0; r < h; r++) line[r] = grid[r * w + c];
  return line;
}

// Runs line solving to a fixpoint, starting from the given dirty lines.
// Mutates grid. parentCounts (the counts of the caller's grid state) is
// copied and updated in place for lines this call solves; lines it never
// touches keep their (still valid) counts, since their cells did not
// change. Returns:
//   { ok: boolean, solved: boolean, counts: Float64Array }
// counts holds the completion count per line (rows first, then cols).
// When the line-solve budget is hit, stats.abort is set and ok is false.
function propagate(grid, puzzle, stats, dirtyIds, parentCounts) {
  const { w, h, rows, cols } = puzzle;
  const counts = parentCounts
    ? Float64Array.from(parentCounts)
    : new Float64Array(h + w).fill(Infinity);
  // Dirty queue: line ids 0..h-1 rows, h..h+w-1 cols.
  const queue = [];
  const inQueue = new Uint8Array(h + w);
  for (const id of dirtyIds) {
    if (!inQueue[id]) {
      queue.push(id);
      inQueue[id] = 1;
    }
  }
  let unknown = 0;
  for (let i = 0; i < w * h; i++) if (grid[i] === -1) unknown++;

  while (queue.length > 0) {
    const id = queue.shift();
    inQueue[id] = 0;
    const isRow = id < h;
    const line = isRow ? getRow(grid, w, id) : getCol(grid, w, h, id - h);
    const clues = isRow ? rows[id] : cols[id - h];
    stats.lineSolves++;
    stats.budget.lineSolves++;
    if (
      stats.lineSolves > MAX_LINE_SOLVES ||
      stats.budget.lineSolves > MAX_TOTAL_LINE_SOLVES
    ) {
      stats.abort = true;
      return { ok: false, solved: false, counts };
    }
    const res = solveLine(line, clues);
    if (res === null) return { ok: false, solved: false, counts };
    counts[id] = res.total;
    let changed = false;
    for (let p = 0; p < line.length; p++) {
      if (line[p] !== -1) continue;
      let v = -1;
      if (res.canFill[p] && !res.canEmpty[p]) v = 1;
      else if (res.canEmpty[p] && !res.canFill[p]) v = 0;
      if (v === -1) continue;
      const gi = isRow ? id * w + p : p * w + (id - h);
      grid[gi] = v;
      unknown--;
      changed = true;
      // The crossing line of this cell becomes dirty.
      const crossId = isRow ? h + p : p;
      if (!inQueue[crossId]) {
        queue.push(crossId);
        inQueue[crossId] = 1;
      }
    }
    if (changed && unknown === 0) break;
  }
  return { ok: true, solved: unknown === 0, counts };
}

// ---------------------------------------------------------------------------
// Probing
//
// For each unknown cell of the most constrained line, try both values with
// full propagation. If one value contradicts, the other is forced: set it
// in grid (mutated), re-propagate, and keep counts in sync. Returns
// { forced, dead, impacts, aborted }; impacts maps a cell index to the
// number of cells each value forced (for branching), dead means the grid
// itself is contradictory.
// ---------------------------------------------------------------------------

function probeRound(grid, puzzle, stats, counts) {
  const { w, h } = puzzle;
  let bestLine = -1;
  let bestTotal = Infinity;
  for (let id = 0; id < h + w; id++) {
    const t = counts[id];
    if (t > 1 && t < bestTotal) {
      bestTotal = t;
      bestLine = id;
    }
  }
  if (bestLine === -1) return { forced: false, dead: false, impacts: null };
  const isRow = bestLine < h;
  const lineLen = isRow ? w : h;
  const candidates = [];
  for (let p = 0; p < lineLen && candidates.length < PROBE_CANDIDATES; p++) {
    const gi = isRow ? bestLine * w + p : p * w + (bestLine - h);
    if (grid[gi] === -1) candidates.push(gi);
  }

  let forcedAny = false;
  const impacts = new Map();
  for (const gi of candidates) {
    if (grid[gi] !== -1) continue; // forced by an earlier probe this round
    const r = Math.floor(gi / w);
    const c = gi % w;
    const dirty = [r, h + c];
    let forced = -1;
    let contradiction = false;
    const forcedCounts = [0, 0];
    for (let v = 0; v < 2; v++) {
      const copy = Int8Array.from(grid);
      copy[gi] = v;
      const res = propagate(copy, puzzle, stats, dirty, counts);
      if (stats.abort) return { forced: forcedAny, dead: false, impacts: null, aborted: true };
      if (!res.ok) {
        if (forced === -1) forced = 1 - v;
        else contradiction = true; // both values contradict
      } else {
        let n = 0;
        for (let i = 0; i < copy.length; i++) if (grid[i] === -1 && copy[i] !== -1) n++;
        forcedCounts[v] = n;
      }
    }
    if (contradiction) return { forced: false, dead: true, impacts: null };
    impacts.set(gi, { f0: forcedCounts[0], f1: forcedCounts[1] });
    if (forced !== -1) {
      grid[gi] = forced;
      const res = propagate(grid, puzzle, stats, dirty, counts);
      if (stats.abort) return { forced: true, dead: false, impacts: null, aborted: true };
      if (!res.ok) return { forced: false, dead: true, impacts: null };
      counts.set(res.counts);
      forcedAny = true;
    }
  }
  return { forced: forcedAny, dead: false, impacts };
}

// ---------------------------------------------------------------------------
// Depth-first search
// ---------------------------------------------------------------------------

function search(grid, puzzle, stats, nodesLeft, dirtyIds, parentCounts, depth) {
  stats.nodes = (stats.nodes || 0) + 1;
  const prop = propagate(grid, puzzle, stats, dirtyIds, parentCounts);
  if (stats.abort) return null;
  if (!prop.ok) return null;
  if (prop.solved) return grid;
  if (nodesLeft <= 0) return null;

  const { w, h, rows, cols } = puzzle;
  const counts = prop.counts;

  // Probing at shallow depths: force whatever trial assignments prove.
  let impacts = null;
  if (depth <= PROBE_DEPTH) {
    for (let round = 0; round < PROBE_ROUNDS; round++) {
      const pr = probeRound(grid, puzzle, stats, counts);
      if (stats.abort) return null;
      if (pr.dead) return null;
      impacts = pr.impacts;
      if (!pr.forced) break;
      let unk = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] === -1) unk++;
      if (unk === 0) return grid;
    }
  }

  // Branch on the most constrained line: enumerate its completions and
  // try each as a whole when there are few of them.
  let bestLine = -1;
  let bestTotal = Infinity;
  for (let id = 0; id < h + w; id++) {
    const t = prop.counts[id];
    if (t > 1 && t <= ENUM_CAP && t < bestTotal) {
      bestTotal = t;
      bestLine = id;
    }
  }
  if (bestLine !== -1) {
    const isRow = bestLine < h;
    const line = isRow ? getRow(grid, w, bestLine) : getCol(grid, w, h, bestLine - h);
    const clues = isRow ? rows[bestLine] : cols[bestLine - h];
    const completions = enumerateLine(line, clues, ENUM_CAP);
    if (completions !== null && completions.length > 0) {
      // Only the lines crossing the assigned line can change.
      const childDirty = [];
      if (isRow) {
        for (let c = 0; c < w; c++) childDirty.push(h + c);
      } else {
        for (let r = 0; r < h; r++) childDirty.push(r);
      }
      const childCounts = Float64Array.from(prop.counts);
      childCounts[bestLine] = 1;
      for (const comp of completions) {
        const copy = Int8Array.from(grid);
        for (let p = 0; p < line.length; p++) {
          const gi = isRow ? bestLine * w + p : p * w + (bestLine - h);
          copy[gi] = comp[p];
        }
        const found = search(copy, puzzle, stats, nodesLeft - 1, childDirty, childCounts, depth + 1);
        if (found !== null) return found;
        if (stats.abort) return null;
      }
      return null;
    }
    // Enumeration unavailable; fall through to cell branching.
  }

  // Cell branching from probe impacts: the cell whose weaker side still
  // forces the most, likelier value first.
  if (impacts !== null && impacts.size > 0) {
    let branchGi = -1;
    let bestImpact = -1;
    let tryFirst = 1;
    for (const [gi, imp] of impacts) {
      if (grid[gi] !== -1) continue;
      const m = Math.min(imp.f0, imp.f1);
      if (m > bestImpact) {
        bestImpact = m;
        branchGi = gi;
        tryFirst = imp.f1 >= imp.f0 ? 1 : 0;
      }
    }
    if (branchGi !== -1) {
      const rowId = Math.floor(branchGi / w);
      const colId = h + (branchGi % w);
      const childDirty = [rowId, colId];
      for (let t = 0; t < 2; t++) {
        const v = t === 0 ? tryFirst : 1 - tryFirst;
        const copy = Int8Array.from(grid);
        copy[branchGi] = v;
        const found = search(copy, puzzle, stats, nodesLeft - 1, childDirty, prop.counts, depth + 1);
        if (found !== null) return found;
        if (stats.abort) return null;
      }
      return null;
    }
  }

  // Cell branching: most balanced unknown cell of the most constrained
  // line, likelier value first.
  let branchLine = -1;
  bestTotal = Infinity;
  for (let id = 0; id < h + w; id++) {
    const t = prop.counts[id];
    if (t > 1 && t < bestTotal) {
      bestTotal = t;
      branchLine = id;
    }
  }
  if (branchLine === -1) return null;

  const isRow = branchLine < h;
  const line = isRow ? getRow(grid, w, branchLine) : getCol(grid, w, h, branchLine - h);
  const clues = isRow ? rows[branchLine] : cols[branchLine - h];
  const vc = lineValueCounts(line, clues);
  let bestP = -1;
  let bestBalance = Infinity;
  for (let p = 0; p < line.length; p++) {
    if (line[p] !== -1) continue;
    const f = vc.fill[p];
    const e = vc.empty[p];
    if (f === 0 && e === 0) continue;
    const balance = Math.max(f, e) / (f + e);
    if (balance < bestBalance) {
      bestBalance = balance;
      bestP = p;
    }
  }
  if (bestP === -1) return null;

  const gi = isRow ? branchLine * w + bestP : bestP * w + (branchLine - h);
  const tryFirst = vc.fill[bestP] >= vc.empty[bestP] ? 1 : 0;
  // Only the branched cell's row and column can change below.
  const rowId = isRow ? branchLine : bestP;
  const colId = h + (isRow ? bestP : branchLine - h);
  const childDirty = [rowId, colId];
  for (let t = 0; t < 2; t++) {
    const v = t === 0 ? tryFirst : 1 - tryFirst;
    const copy = Int8Array.from(grid);
    copy[gi] = v;
    const found = search(copy, puzzle, stats, nodesLeft - 1, childDirty, prop.counts, depth + 1);
    if (found !== null) return found;
    if (stats.abort) return null;
  }
  return null;
}

// Best-effort fallback when search runs out of budget: fill each unknown
// cell with the value its row's line solver counts as more likely.
function guessFill(grid, puzzle) {
  const { w, h, rows } = puzzle;
  const out = Int8Array.from(grid);
  for (let r = 0; r < h; r++) {
    const line = getRow(out, w, r);
    if (!line.includes(-1)) continue;
    const res = solveLine(line, rows[r]);
    if (res === null) {
      for (let c = 0; c < w; c++) if (out[r * w + c] === -1) out[r * w + c] = 0;
      continue;
    }
    const vc = lineValueCounts(line, rows[r]);
    for (let c = 0; c < w; c++) {
      if (out[r * w + c] === -1) out[r * w + c] = vc.fill[c] >= vc.empty[c] ? 1 : 0;
    }
  }
  return out;
}

function solvePuzzle(puzzle, budget) {
  const { w, h } = puzzle;
  const grid = new Int8Array(w * h).fill(-1);
  const stats = { lineSolves: 0, nodes: 0, abort: false, budget };
  const allLines = [];
  for (let i = 0; i < h + w; i++) allLines.push(i);
  const found = search(grid, puzzle, stats, MAX_NODES, allLines, undefined, 0);
  if (found !== null) return found;
  return guessFill(grid, puzzle);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function render(grid, w, h) {
  const out = [];
  for (let r = 0; r < h; r++) {
    let line = "";
    for (let c = 0; c < w; c++) line += grid[r * w + c] === 1 ? "#" : ".";
    out.push(line);
  }
  return out.join("\n") + "\n";
}

function main() {
  const ids = fs
    .readdirSync(INPUT_DIR)
    .filter((d) => /^i\d+$/.test(d))
    .sort();
  const budget = { lineSolves: 0 };
  for (const id of ids) {
    const text = fs.readFileSync(path.join(INPUT_DIR, id, "puzzle.txt"), "utf8");
    const puzzle = parsePuzzle(text);
    const grid = solvePuzzle(puzzle, budget);
    const outDir = path.join(OUTPUT_DIR, id);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "solution.txt"), render(grid, puzzle.w, puzzle.h));
  }
}

main();
