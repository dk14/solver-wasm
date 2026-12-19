# solver-wasm

WASM port of the `dk14/enigma` solver — same `solveG`, no promises, no generators.

The JS solver dies on V8 at ~10M steps (promises + generators + `Set`/`Map`
per node). This version will be a flat state machine over a flat node table,
so construction  + solving will be tied together in AssemblyScript.

Demo / original JS version: **[dk14/enigma](https://github.com/dk14/enigma)**

> This repo is the WASM engine. The [demo](https://enigma.doomsdayexplorer.online/sat) / UI / experiments live in `enigma`.


---

## What the demo proves


- `steps` (DAG ids) flatten after `inputBits >= word size` — not EXP in
  message length `L`. Longer message = same canonical cases, reused via memo.
- Cost is `~c * nodes(DAG)`, not `~c * 2^L`. Whether `nodes(w)` is cubic in
  word size `w` is tested by sweeping `sha2 / sha4 / sha8 / sha16 / sha32 / sha64 / sha128`.


# What this repo gonna prove

That it scales practically, for prod-level solver.

Enigma's single-frame (no-async-no-gen) solver `solveF` will be used as a basis for wasm version, rather than AI-generated code.

> Use cases for wasm-solver: bitcoin mining, static analysis, general problem solving (eg in genetics, or goal-oriented planning), cyber-defense (Explorer Network)

# Goals

This future solver, even in worst case, should ALWAYS be faster than brute-force for SHA-256. This is achievable in theory since solver is heavy-poly (not EXP), low-level optimization would allow to achieve in practice and compete with ASICs. And fun to do.
