# solver-wasm

WASM port of the `dk14/enigma` solver — same `solveG`, no promises, no generators.

The JS solver dies on V8 at ~10M DAG nodes (promises + generators + `Set`/`Map`
per node). This version is a flat state machine over a flat node table,
so construction + solving are tight loops in AssemblyScript.

Demo / original JS version: **[dk14/enigma](https://github.com/dk14/enigma)**

> This repo is the WASM engine. The demo / UI / experiments live in `enigma`.
>
> Enigma's solver `solveF` will be used as a basis for wasm version, rather than AI-generated code

---

## What the demo proves

- `steps / expressions ≈ 0.24` for sha4, 6 bits — solver visits each DAG id ~once,
  it does not re-walk the DAG exponentially.
- `expressions` (DAG ids) flatten after `inputBits >= word size` — not EXP in
  message length `L`. Longer message = same canonical cases, reused via memo.
- Cost is `~c * nodes(DAG)`, not `~c * 2^L`. Whether `nodes(w)` is cubic in
  word size `w` is tested by sweeping `sha2 / sha4 / sha8 / sha16 / sha32 / sha64 / sha128`.


# What this repo gonna prove

That it scales practically, for prod-level solver.

## Architecture

| JS | WASM |
|---|---|
| `async function* solveG` + `for await` + `yield` | `Frame` stack + `state: i32` + `solveStep(): 0/1/2` |
| `accF = flatMap(accF, nextGen)` | Linked list `AccFrame` per `toSolve[i]`, one per level of `solveVariations` |
| `throw ii` (tree collapsed) | Return code `ACC_EMPTY`, `emptyAt = ii` — odometer shortcut, no exception |
| `positions[]` odometer | `positions[] / limits[]` on the AND `Frame`, `incrementAtPosition()` |
| `{...exp, pos, neg, posPath}` objects | Flat `Int32Array` node table, `STRIDE = 12 i32s` per node, C-like pointers |
| `data: () => sorted` / `exp: () => exp` thunks | **Lazy**: constructors are O(1), `rank / pos/neg / xhash / sort` computed on first `getRank() / ensurePosNeg() / sortChildrenInPlace()`, memoized |
| `globalCtx.memo = {}` string keys | Hashed memo table `1 << 20` slots, `memoHashFull(exp, pos, neg, k)` |
| `await tick()` / `progress()` | Host pumps `solveStep()` in chunks. UI = foreign `postMessage(string)` |

Node layout (`assembly/index.ts`):
