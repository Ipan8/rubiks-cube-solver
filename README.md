# DEEP-PHASE — Rubik's Cube solver

Entry for [Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) ($175).

A two-phase solver built from first principles in a single `main.ts`
(Node 22, no dependencies). It answers all 10 cubes of a set in one
run, within the 60-second wall.

## How it works

- **Cubie model** (`cp`/`co`/`ep`/`eo`) with the standard face-turn
  definitions.
- **Coordinates**: corner twist (2187), edge flip (2048), UD-slice
  (495), corner permutation (40320), UD-edge permutation (40320),
  slice permutation (24).
- **All move tables and pruning tables are computed at start-up** by
  BFS over the coordinates — no tables are shipped, no solver code is
  copied or ported.
- **Phase 1 (IDA\*)** reaches the G1 subgroup from many starting
  solutions (multi-start: plain DFS plus per-first-move enumeration
  at depths d1+1..d1+4, de-duplicated by G1 state).
- **Phase 2 (IDA\*)** searches inside G1 with a node budget — never
  wall-clock time, so two runs are byte-identical.
- **Move compression** merges/cancels adjacent same-face turns.
- **Budgets are node counts**: a per-candidate cap, a per-cube
  fair-share allowance, and a whole-run cap, so a hard set can never
  hit the 60-second wall.

## Local verification (practice set, official scorer)

- Practice score **625,340** (average 20.4 moves; baseline 564,967),
  run twice with byte-identical output.
- Fresh sets drawn the same way: 670,084 and 608,744.
- Runtime about 6 seconds for 10 cubes locally.
