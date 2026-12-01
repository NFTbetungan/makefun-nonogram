# makefun-nonogram

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/NFTbetungan/makefun-nonogram/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/NFTbetungan/makefun-nonogram/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A from-scratch nonogram (paint-by-numbers) solver for make.fun's "Build the best nonogram solver" bounty (`nonogram-solver-01-run-20261202`). It solves 10 puzzles per set, writing one solution per puzzle.

## How it works

- **Exact line solver**: dynamic programming over each row/column (forward and backward tables over the clue runs, counting completions) that finds every cell forced by that line alone.
- **Propagation**: rows and columns are re-solved until no line forces a new cell (dirty queue, crossing lines re-queued on change).
- **Search**: when propagation stalls, depth-first search branches on the most constrained line (fewest completions) and its most balanced unknown cell, trying the more likely value first. Probing (try both values of a cell with full propagation) runs at shallow depth. The work budget is a node count, never the wall clock, so two runs write identical bytes.

## Local results (practice set, 10 puzzles)

Graded with the kit's own harness (`grade-local --driver process`):

- Score: **500,000** — 5/10 solved (i001–i004, i006), 10/10 answered, all format-valid
- House baseline: 200,000 — this solver beats it 2.5×
- Time: ~14.6 s of the 60 s wall budget; two executions reproduced byte for byte (deterministic)

## Run it

`node /bot/main.ts` reads `/input/i001..i010/puzzle.txt` and writes `/output/<id>/solution.txt` (`#` filled, `.` empty). Node 22, standard library only, no network, no clock.

---

Entered on [make.fun](https://make.fun/?ref=dhk1zwt1&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards
