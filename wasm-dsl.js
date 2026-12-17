import loader from "https://cdn.jsdelivr.net/npm/@assemblyscript/loader@0.27/index.js";

// ---------- load ----------
let wasm = null;
let TEMPLATE = -1; // the `templateVar = 1` from JS — in WASM it's a node id, not a number

export async function initWasm(wasmUrl, onProgress) {
  const postMessage = (msg) => onProgress?.(msg, "cyan");

  // WASM may import postMessage from "env" OR from "index" (file name)
  // Provide both, so it works either way. Loader adds memory/abort/etc.
  const imports = {
    env: { postMessage },
    index: { postMessage },
  };

  const instance = await loader.instantiateStreaming(fetch(wasmUrl), imports);
  wasm = instance.exports;
  wasm.resetCtx();
  TEMPLATE = wasm.v();
  return wasm;
}
export function getWasm() { return wasm; }

// ---------- DSL — same names as your <script id="dsl"> ----------
// In JS: and(...arr) where arr are exp objects. Here: arr are i32 node ids.
export const v = () => wasm.v();
export const and = (...arr) => wasm.mkAnd(arr);
export const or = (...arr) => wasm.mkOr(arr);
export const not = (e) => wasm.mkNot(e);
export const xor = (a, b) => wasm.mkXor(a, b);
export const one = () => wasm.mkOne(TEMPLATE);
export const zero = () => wasm.mkZero(TEMPLATE);

// ---------- dsl-high ----------
export const allocateArray = (n) => Array.from({ length: n }, () => v());
export const appendArrays = (a, b) => [...a, ...b];
export const andArrays = (a, b) => a.map((x, i) => and(x, b[i]));
export const orArrays = (a, b) => a.map((x, i) => or(x, b[i]));
export const xorArrays = (a, b) => a.map((x, i) => xor(x, b[i]));
export const shiftArray = (arr, k) => arr.map((x, i) => arr[i + k] ?? zero());
export function numberToArray(num, k) {
  // JS: reverse, LSB first. Same as WASM numToArr.
  const out = [];
  for (let i = 0; i < k; i++) out.push(((num >> i) & 1) ? one() : zero());
  return out;
}
export const eqArrays = (a, b) => and(...a.map((x, i) => not(xor(x, b[i]))));
export function xorMany(...arrs) {
  let acc = arrs[0];
  for (let k = 1; k < arrs.length; k++) acc = acc.map((x, i) => xor(x, arrs[k][i]));
  return acc;
}

// ---------- sha constructors ----------
// If you want JS-side construction (for custom hashes), use the same code as before,
// but with the wrappers above — it will call WASM per node, no JS objects.
// For sha8, prefer the WASM-native builder: one call, no JS loop.
export const buildSha8 = (msgLen) => wasm.buildSha8(msgLen, TEMPLATE);
export const buildSha8Js = (msgLen) => {
  // JS-side version, using wrappers — for sha4 / sha16 / custom, paste your sha256DSL* here
  // Example: sha4 with chunk loop, using wrappers only:
  const L = msgLen;
  const msg = allocateArray(L);
  const kPad = (12 - ((L + 1) % 16) + 16) % 16;
  let padded = [...msg, one()];
  for (let i = 0; i < kPad; i++) padded.push(zero());
  padded = [...padded, ...numberToArray(L, 4)];
  let H = numberToArray(0x6, 4);
  const K = [0x8, 0x1, 0xf, 0x5].map(n => numberToArray(n, 4));
  for (let chunk = 0; chunk < padded.length / 16; chunk++) {
    const block = padded.slice(chunk * 16, chunk * 16 + 16);
    const W = [];
    for (let i = 0; i < 4; i++) W.push(block.slice(i * 4, i * 4 + 4));
    // rounds, a..h = rotations of H — same as your JS, but via wrappers
    // ... paste your sha4 rounds here, using and/or/not/xor/andArrays etc.
    // H = add(H, a)
  }
  return H[0];
};

// ---------- solver — same signature as your project ----------
let globalCtx = null;
const ctxQueue = [];
export async function acquireCtx() {
  if (globalCtx !== null) await new Promise(r => ctxQueue.push(r));
  globalCtx = {};
  wasm.resetCtx();
  TEMPLATE = wasm.v();
  return globalCtx;
}
export async function releaseCtx(ctx) {
  if (globalCtx !== ctx) throw "wrong ctx";
  globalCtx = null;
  const next = ctxQueue.shift();
  if (next) next();
}

// solve(expNodeId) -> resultNodeId | null, like old `await solve(exp)`
export async function solve(exp, opts = {}) {
  const { chunkSteps = 5000, yieldEveryMs = 0 } = opts;
  wasm.solveInit(exp);
  let r = 0;
  while (true) {
    for (let i = 0; i < chunkSteps; i++) {
      r = wasm.solveStep();
      if (r !== 0) break;
    }
    if (r === 1) {
      const result = wasm.getOutResult();
      const pos = [], neg = [];
      for (let i = 0; i < wasm.getOutPosLen(); i++) pos.push(wasm.getOutPosAt(i));
      for (let i = 0; i < wasm.getOutNegLen(); i++) neg.push(wasm.getOutNegAt(i));
      return { result, pos, neg, count: result };
    }
    if (r === 2) return null;
    await new Promise(res => setTimeout(res, yieldEveryMs));
  }
}

// solveAll(exp) -> async generator, like `for await (s of solveG(exp))`
export async function* solveAll(exp, opts = {}) {
  const { chunkSteps = 5000 } = opts;
  wasm.solveInit(exp);
  let r = 0;
  while (true) {
    for (let i = 0; i < chunkSteps; i++) {
      r = wasm.solveStep();
      if (r !== 0) break;
    }
    if (r === 1) {
      const result = wasm.getOutResult();
      const pos = [], neg = [];
      for (let i = 0; i < wasm.getOutPosLen(); i++) pos.push(wasm.getOutPosAt(i));
      for (let i = 0; i < wasm.getOutNegLen(); i++) neg.push(wasm.getOutNegAt(i));
      yield { result, pos, neg };
      continue;
    }
    if (r === 2) return;
    await new Promise(res => setTimeout(res, 0));
  }
}

// ---------- show / solutionToNum — JS side, reads WASM table ----------
// Old JS show() walked exp.data() / exp.exp(). Now walk via getters.
export function show(node) {
  if (node == null || node < 0) return "not found";
  const op = wasm.getNodeOp(node);
  if (op === 0) return "$" + wasm.getNodeId(node);
  if (op === 3) return ` -(${show(wasm.getChild(node, 0))}) `;
  const n = wasm.getChildCount(node);
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(show(wasm.getChild(node, i)));
  if (op === 1) return parts.join("");
  if (op === 2) return `(${parts.join(" + ")})`;
  return "?";
}
export function getSteps() { return wasm.getSteps(); }
export function getTicks() { return wasm.getTicks(); }
export function getHits() { return wasm.getHits(); }
export function nodeCount() { return wasm.nodeCountExport(); }