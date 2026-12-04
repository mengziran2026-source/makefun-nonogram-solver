# makefun-nonogram-solver

An entry for make.fun's [nonogram-solver-01 bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202):
one program, `main.ts` at the repository root, run on Node.js 22, that answers every instance of a
drawn set of ten nonograms and writes `/output/<id>/solution.txt`.

Node 22 runs the file directly (type stripping), so there is nothing to build and no dependencies:

```sh
# a set of instances under ./input/i001 ... ./input/i010
node main.ts                                  # reads /input, writes /output
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`MAKEFUN_VERBOSE=1` prints one line per instance: size, whether it was solved, and the work it spent.

## How it works

The two halves of a nonogram interact only through the cells they share, so the solver alternates
between exact reasoning inside one line and search across lines.

**1. Exact line solving.** For a row or column of `n` cells with blocks `b1..bk`, a forward DP counts
the ways to place the first `i` blocks inside the first `p` cells, and a backward DP does the same from
the other end. The product of the two counts, summed over every placement of every block, gives for
each cell the number of completions of that line that fill it. A cell filled in every completion is
filled; a cell filled in none is empty; a line with no completion at all is a contradiction. This is
exactly what the line alone implies — no deduction is ever missed and none is ever wrong — and it costs
`O(k n)`, so a 70-cell line resolves in microseconds. A dirty queue of rows and columns limits
re-solving to the lines a change actually touches.

Counts saturate at 1e12; a deduction is only taken from a count that is still exact, so saturation can
only cost a deduction, never invent one.

**2. Branch and bound.** When propagation stalls, the search takes the line with the fewest completions
— the tightest constraint left in the puzzle — and, inside it, the cell whose filled probability is
nearest one half, then tries the likelier value first. States are copied per decision, so backtracking
restores an exact fixpoint. Depth-first, no restarts, no randomness.

**Cost control.** Time is never read: the program cannot see the clock, so it stays deterministic and
two runs of the same input produce the same bytes. Instead every line solve is charged
`(k+1)(n+1)` units of work, which is its DP volume, and each instance gets a budget in those units plus
a cap on what the whole set has left. A set that cannot be solved is abandoned at its budget and
answered with the partial grid rather than run past the wall.

## Practice set

The kit's ten practice instances (`practice/input`), graded with the kit's own scorer:

| instance | size | points |
| --- | --- | --- |
| i001 | 22x17 | 1000 |
| i002 | 23x20 | 1000 |
| i003 | 30x24 | 1000 |
| i004 | 26x21 | 1000 |
| i005 | 44x43 | 0 |
| i006 | 49x40 | 1000 |
| i007 | 61x66 | 0 |
| i008 | 60x67 | 0 |
| i009 | 65x69 | 0 |
| i010 | 65x68 | 0 |

**Score: 500,000 / 1,000,000**, every instance answered in the stated format, ten of ten answered.
The house baseline, `line-guess 1.0.0`, scores **200,000** on the same set (it solves i001 and i003 and
misses), so this entry is 2.5x the baseline. The kit's own CLI agrees:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process
# score 500000, passed 1, answered 10, L1 regrade reproduced byte for byte
```

The whole practice set runs in about 13 s of a 60 s wall.

### Why five instances stay at zero

These puzzles are drawn from random grids at ~50% density, and the generator keeps only the ones that
line solving cannot finish. Random-noise clues turn out to be *locally* almost empty: on i005 full
propagation to a fixpoint leaves 1874 of 1892 cells unknown, and on i007 4024 of 4026 — a handful of
cells, not a handful of rows. So the instance is a global constraint problem with (as far as the
experiments below could tell) essentially one solution, and every local inference is exhausted in the
first milliseconds.

Measured on this machine, with the same solver and a 25 s per-instance budget:

- i005 and i009 stay unsolved at 1.5e9 work units (about 25 s each, ~20x the shipped budget), so the
  shipped budgets are not what is losing them — the search itself is.
- A CDCL SAT solver (CaDiCaL, via the `pysat` wheel) on a standard block-placement encoding of i005
  needs 24.5 s and 87k variables to find a solution, so a JavaScript SAT port is out of reach inside
  the set's single wall too.
- A min-conflicts local search on the "fewest cell flips to satisfy each line" objective descends to a
  cost of ~100 broken lines out of 130 and then plateaus; on a unique solution that is a local optimum,
  not a path to the answer.

That is the honest boundary of this entry: all four small instances and one of the two 40-50 instances
fall to propagation and a little search; the rest need a stronger global method than branch and bound
over cells.

## Notes

- No dependency, no bundled code, no network access, no clock, no randomness. All of `main.ts` was
  written for this entry.
- Answers are written for every instance, including the ones the solver gives up on, so the entry
  always passes the gate.

MIT licensed; see `LICENSE`.
