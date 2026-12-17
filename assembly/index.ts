// ============ assembly/index.ts — merged, LAZY, C-like pointers ============
// No decorators (VS Code safe). Host provides env.postMessage.
declare function postMessage(msg: string): void;

// ---------- constants ----------
const OP_VAR: i32 = 0;
const OP_AND: i32 = 1;
const OP_OR: i32 = 2;
const OP_NOT: i32 = 3;

const ST_ENTER: i32 = 0;
const ST_AND_INIT: i32 = 1;
const ST_AND_ODOMETER: i32 = 2;
const ST_OR_K_UNDEF: i32 = 4;
const ST_OR_YIELD: i32 = 6;
const ACC_ENTER: i32 = 0;
const ACC_WAIT_CHILD: i32 = 1;

// ---------- ctx ----------
class Ctx {
  counter: i32 = 0; seed: i32 = 0; steps: i32 = 0; ticks: i32 = 0;
  hits: i32 = 0; cutoffs: i32 = 0; interrupt: bool = false;
  enableConstants: bool = true; nomemo: bool = false;
  disableOrder: bool = false; disabelGenVal: bool = false;
  stepOver: bool = false; enableGenvalRecovery: bool = false;
  disableAtomicity: bool = false; reportRate: i32 = 10000;
  memolimit: i32 = 0; memoStop: bool = false; bug: bool = false;
}
let ctx = new Ctx();

// ---------- C-like node table ----------
// One node = STRIDE i32s in `nodes`. No objects, no per-node alloc.
// All derived fields start -1 / 0 = unknown, computed on demand.
const STRIDE: i32 = 12;
const F_OP: i32 = 0, F_ID: i32 = 1, F_C0: i32 = 2, F_CS: i32 = 3, F_CC: i32 = 4;
const F_RANK: i32 = 5, F_MAXW: i32 = 6, F_XHASH: i32 = 7, F_CONST: i32 = 8;
const F_NEG: i32 = 9, F_SYN: i32 = 10, F_FLAGS: i32 = 11;
const FLAG_POSNEG: i32 = 1, FLAG_SORTED: i32 = 2;
const LEAF_WORDS: i32 = 32; // 1024 leafs

let nodes = new Int32Array(1 << 20 * STRIDE);
let nodeCount: i32 = 0;
let children = new Int32Array(1 << 22);
let childTotal: i32 = 0;
let nodePos = new Int32Array(1 << 20 * LEAF_WORDS);
let nodeNeg = new Int32Array(1 << 20 * LEAF_WORDS);
let leafCount: i32 = 0;

function nodeAt(n: i32, f: i32): i32 { return nodes[n * STRIDE + f]; }
function setNode(n: i32, f: i32, v: i32): void { nodes[n * STRIDE + f] = v; }
function growNodes(): void {
  let nn = new Int32Array(nodes.length * 2); nn.set(nodes); nodes = nn;
  let np = new Int32Array(nodePos.length * 2); np.set(nodePos); nodePos = np;
  let ng = new Int32Array(nodeNeg.length * 2); ng.set(nodeNeg); nodeNeg = ng;
  let nc = new Int32Array(children.length * 2); nc.set(children); children = nc;
}
function allocNode(op: i32): i32 {
  if ((nodeCount + 1) * STRIDE >= nodes.length) growNodes();
  let n = nodeCount++;
  setNode(n, F_OP, op); setNode(n, F_ID, ctx.counter);
  setNode(n, F_C0, -1); setNode(n, F_CS, -1); setNode(n, F_CC, 0);
  setNode(n, F_RANK, -1); setNode(n, F_MAXW, -1); setNode(n, F_XHASH, -1);
  setNode(n, F_CONST, -1); setNode(n, F_NEG, 0); setNode(n, F_SYN, 0); setNode(n, F_FLAGS, 0);
  return n;
}
// C-like pointer accessors — these replace `exp.data()` / `exp.exp()` thunks
export function getChild(n: i32, i: i32): i32 {
  if (nodeAt(n, F_OP) == OP_NOT) return nodeAt(n, F_C0);
  return children[nodeAt(n, F_CS) + i];
}
export function getChildCount(n: i32): i32 { return nodeAt(n, F_CC); }
export function getNodeId(n: i32): i32 { return nodeAt(n, F_ID); }
export function getNodeOp(n: i32): i32 { return nodeAt(n, F_OP); }

// ---------- lazy derived fields ----------
function includes(arr: Array<i32>, v: i32): bool { for (let i = 0; i < arr.length; i++) if (arr[i] == v) return true; return false; }
function popcount(x: i32): i32 { let c = 0; while (x) { c += x & 1; x >>>= 1; } return c; }

export function getRank(n: i32): i32 {
  let r = nodeAt(n, F_RANK);
  if (r >= 0) return r;
  if (nodeAt(n, F_OP) == OP_VAR) { setNode(n, F_RANK, 0); return 0; }
  // iterative post-order, no recursion
  let stack = new Array<i32>(); let seen = new Array<i32>();
  stack.push(n);
  while (stack.length > 0) {
    let cur = stack[stack.length - 1];
    if (nodeAt(cur, F_RANK) >= 0) { stack.pop(); continue; }
    if (includes(seen, cur)) {
      stack.pop();
      let mx = 0;
      for (let i = 0; i < getChildCount(cur); i++) {
        let cr = nodeAt(getChild(cur, i), F_RANK);
        if (cr > mx) mx = cr;
      }
      setNode(cur, F_RANK, mx + 1);
      continue;
    }
    seen.push(cur);
    for (let i = 0; i < getChildCount(cur); i++) stack.push(getChild(cur, i));
  }
  return nodeAt(n, F_RANK);
}
export function getMaxW(n: i32): i32 {
  let w = nodeAt(n, F_MAXW);
  if (w >= 0) return w;
  if (nodeAt(n, F_OP) == OP_VAR) { setNode(n, F_MAXW, 1); return 1; }
  if (nodeAt(n, F_OP) == OP_NOT) { let v = getMaxW(getChild(n, 0)); setNode(n, F_MAXW, v); return v; }
  let mx = getChildCount(n);
  for (let i = 0; i < getChildCount(n); i++) {
    let cw = getMaxW(getChild(n, i));
    if (cw > mx) mx = cw;
  }
  setNode(n, F_MAXW, mx); return mx;
}
export function ensurePosNeg(n: i32): void {
  if ((nodeAt(n, F_FLAGS) & FLAG_POSNEG) != 0) return;
  // iterative post-order: ensure children first
  let stack = new Array<i32>(); let seen = new Array<i32>();
  stack.push(n);
  while (stack.length > 0) {
    let cur = stack[stack.length - 1];
    if ((nodeAt(cur, F_FLAGS) & FLAG_POSNEG) != 0) { stack.pop(); continue; }
    if (includes(seen, cur)) {
      stack.pop();
      let pb = cur * LEAF_WORDS;
      let op = nodeAt(cur, F_OP);
      if (op == OP_VAR) {
        nodePos[pb + (nodeAt(cur, F_ID) >> 5)] |= (1 << (nodeAt(cur, F_ID) & 31));
      } else if (op == OP_NOT) {
        let e = getChild(cur, 0); let eb = e * LEAF_WORDS;
        for (let w = 0; w < LEAF_WORDS; w++) { nodePos[pb + w] = nodeNeg[eb + w]; nodeNeg[pb + w] = nodePos[eb + w]; }
      } else {
        for (let i = 0; i < getChildCount(cur); i++) {
          let cb = getChild(cur, i) * LEAF_WORDS;
          for (let w = 0; w < LEAF_WORDS; w++) { nodePos[pb + w] |= nodePos[cb + w]; nodeNeg[pb + w] |= nodeNeg[cb + w]; }
        }
      }
      setNode(cur, F_FLAGS, nodeAt(cur, F_FLAGS) | FLAG_POSNEG);
      continue;
    }
    seen.push(cur);
    for (let i = 0; i < getChildCount(cur); i++) stack.push(getChild(cur, i));
  }
}
function riskOf(n: i32): i32 {
  ensurePosNeg(n);
  let c = 0; let pb = n * LEAF_WORDS;
  for (let i = 0; i < LEAF_WORDS; i++) c += popcount(nodePos[pb + i] & nodeNeg[pb + i]);
  return c;
}
function compareNodes(a: i32, b: i32): i32 {
  let ra = getRank(a); let rb = getRank(b);
  if (ra != rb) return ra - rb;
  let ka = riskOf(a); let kb = riskOf(b);
  if (ka != kb) return ka - kb;
  let wa = getMaxW(a); let wb = getMaxW(b);
  if (wa != wb) return wa - wb;
  return nodeAt(a, F_XHASH) - nodeAt(b, F_XHASH);
}
function sortChildrenInPlace(n: i32): void {
  if ((nodeAt(n, F_FLAGS) & FLAG_SORTED) != 0) return;
  if (ctx.disableOrder) { setNode(n, F_FLAGS, nodeAt(n, F_FLAGS) | FLAG_SORTED); return; }
  let cs = nodeAt(n, F_CS); let cc = nodeAt(n, F_CC);
  // insertion sort on flat children slice
  for (let i = 1; i < cc; i++) {
    let key = children[cs + i]; let j = i - 1;
    while (j >= 0 && compareNodes(children[cs + j], key) > 0) { children[cs + j + 1] = children[cs + j]; j--; }
    children[cs + j + 1] = key;
  }
  setNode(n, F_FLAGS, nodeAt(n, F_FLAGS) | FLAG_SORTED);
}

// ---------- DSL — LAZY constructors, O(1) each ----------
export function resetCtx(): void {
  ctx = new Ctx(); nodeCount = 0; childTotal = 0; leafCount = 0;
  nodes = new Int32Array(1 << 20 * STRIDE);
  children = new Int32Array(1 << 22);
  nodePos = new Int32Array(1 << 20 * LEAF_WORDS);
  nodeNeg = new Int32Array(1 << 20 * LEAF_WORDS);
  memoClear();
}
export function v(): i32 {
  ctx.counter++; leafCount++;
  let n = allocNode(OP_VAR);
  setNode(n, F_RANK, 0); setNode(n, F_MAXW, 1);
  return n;
}
export function mkAnd(childs: Array<i32>): i32 {
  if (ctx.interrupt) throw new Error("interrupted!");
  ctx.counter++;
  let n = allocNode(OP_AND);
  setNode(n, F_CS, childTotal); setNode(n, F_CC, childs.length);
  for (let i = 0; i < childs.length; i++) children[childTotal++] = childs[i];
  // NO sort, NO pos/neg, NO rank/xhash here — lazy
  return n;
}
export function mkOr(childs: Array<i32>): i32 {
  if (ctx.interrupt) throw new Error("interrupted!");
  ctx.counter++;
  let n = allocNode(OP_OR);
  setNode(n, F_CS, childTotal); setNode(n, F_CC, childs.length);
  for (let i = 0; i < childs.length; i++) children[childTotal++] = childs[i];
  return n;
}
export function mkNot(e: i32): i32 {
  if (ctx.interrupt) throw new Error("interrupted!");
  ctx.counter++;
  let n = allocNode(OP_NOT);
  setNode(n, F_C0, e); setNode(n, F_CC, 1);
  // const folding is lazy too: only if caller asks getConst(n)
  return n;
}
export function getConst(n: i32): i32 {
  let c = nodeAt(n, F_CONST);
  if (c >= 0) return c;
  if (!ctx.enableConstants) return -1;
  let op = nodeAt(n, F_OP);
  if (op == OP_NOT) {
    let ic = getConst(getChild(n, 0));
    if (ic >= 0) { setNode(n, F_CONST, 1 - ic); return 1 - ic; }
    return -1;
  }
  if (op == OP_AND) {
    for (let i = 0; i < getChildCount(n); i++) if (getConst(getChild(n, i)) == 0) { setNode(n, F_CONST, 0); return 0; }
  }
  if (op == OP_OR) {
    for (let i = 0; i < getChildCount(n); i++) if (getConst(getChild(n, i)) == 1) { setNode(n, F_CONST, 1); return 1; }
  }
  return -1;
}
export function mkOne(t: i32 = 1): i32 { return mkOr([t, mkNot(t)]); }
export function mkZero(t: i32 = 1): i32 { return mkAnd([t, mkNot(t)]); }
export function mkXor(a: i32, b: i32): i32 {
  let nb = mkNot(b); let na = mkNot(a);
  return mkOr([mkAnd([a, nb]), mkAnd([na, b])]);
}
export function mkXorArr(a: Array<i32>, b: Array<i32>): Array<i32> {
  let out = new Array<i32>(a.length);
  for (let i = 0; i < a.length; i++) out[i] = mkXor(a[i], b[i]);
  return out;
}
export function mkAndArr(a: Array<i32>, b: Array<i32>): Array<i32> {
  let out = new Array<i32>(a.length);
  for (let i = 0; i < a.length; i++) out[i] = mkAnd([a[i], b[i]]);
  return out;
}
function syntheticNot(e: i32): i32 {
  let n = allocNode(OP_NOT); setNode(n, F_ID, nodeAt(e, F_ID));
  setNode(n, F_SYN, 1); setNode(n, F_NEG, 1); setNode(n, F_C0, e); setNode(n, F_CC, 1);
  return n;
}
function syntheticAnd(e: i32): i32 { let n = mkAnd([e]); setNode(n, F_SYN, 1); setNode(n, F_NEG, nodeAt(e, F_NEG)); return n; }
function syntheticOr(e: i32): i32 { let n = mkOr([e]); setNode(n, F_SYN, 1); setNode(n, F_NEG, nodeAt(e, F_NEG)); return n; }
function denot(e: i32): i32 {
  if (nodeAt(e, F_OP) == OP_NOT) {
    let inner = getChild(e, 0);
    if (nodeAt(inner, F_OP) == OP_OR) {
      let cs = new Array<i32>();
      for (let i = 0; i < getChildCount(inner); i++) cs.push(denot(syntheticNot(getChild(inner, i))));
      let n = mkAnd(cs); setNode(n, F_NEG, 1); setNode(n, F_SYN, 1); setNode(n, F_ID, nodeAt(inner, F_ID)); return n;
    }
    if (nodeAt(inner, F_OP) == OP_AND) {
      let cs = new Array<i32>();
      for (let i = 0; i < getChildCount(inner); i++) cs.push(denot(syntheticNot(getChild(inner, i))));
      let n = mkOr(cs); setNode(n, F_NEG, 1); setNode(n, F_SYN, 1); setNode(n, F_ID, nodeAt(inner, F_ID)); return n;
    }
    if (nodeAt(inner, F_OP) == OP_NOT) return denot(getChild(inner, 0));
    return syntheticNot(inner);
  }
  if (nodeAt(e, F_OP) == OP_VAR) return e;
  let cs = new Array<i32>();
  for (let i = 0; i < getChildCount(e); i++) cs.push(denot(getChild(e, i)));
  return nodeAt(e, F_OP) == OP_AND ? mkAnd(cs) : mkOr(cs);
}
function getid(e: i32): i32 {
  if (nodeAt(e, F_OP) == OP_VAR) return nodeAt(e, F_ID);
  if (nodeAt(e, F_OP) == OP_NOT && nodeAt(getChild(e, 0), F_OP) == OP_VAR) return nodeAt(getChild(e, 0), F_ID);
  return nodeAt(e, F_ID);
}
function isVal(e: i32): bool { return nodeAt(e, F_OP) == OP_VAR; }
function isNotVal(e: i32): bool { return nodeAt(e, F_OP) == OP_NOT && nodeAt(getChild(e, 0), F_OP) == OP_VAR; }
function isSomeVal(e: i32): bool { return isVal(e) || isNotVal(e); }
function isGenVal(e: i32): bool { return isVal(e) || (!isSomeVal(e) && nodeAt(e, F_NEG) == 0); }
function isGenNotVal(e: i32): bool { return isNotVal(e) || (!isSomeVal(e) && nodeAt(e, F_NEG) != 0); }
function contradicts(e: i32, pos: Array<i32>, neg: Array<i32>): bool {
  let id = getid(e);
  return (isGenNotVal(e) && includes(pos, id)) || (isGenVal(e) && includes(neg, id));
}
function addPos(arr: Array<i32>, e: i32): bool { let id = getid(e); if (includes(arr, id)) return false; arr.push(id); return true; }
function addNeg(arr: Array<i32>, e: i32): bool { let id = getid(e); if (includes(arr, id)) return false; arr.push(id); return true; }
function mergeInto(from: Array<i32>, to: Array<i32>): void { for (let i = 0; i < from.length; i++) if (!includes(to, from[i])) to.push(from[i]); }

export function compactify(e: i32): i32 {
  if (nodeAt(e, F_OP) == OP_VAR) return e;
  if (nodeAt(e, F_OP) == OP_NOT) {
    let inner = compactify(getChild(e, 0));
    if (inner == getChild(e, 0)) return e;
    return mkNot(inner);
  }
  let flat = new Array<i32>();
  for (let i = 0; i < getChildCount(e); i++) {
    let c = getChild(e, i); let cc = compactify(c);
    if (nodeAt(cc, F_OP) == nodeAt(e, F_OP) && getChildCount(cc) > 0) {
      for (let j = 0; j < getChildCount(cc); j++) flat.push(getChild(cc, j));
    } else flat.push(cc);
  }
  if (flat.length == getChildCount(e)) {
    let same = true;
    for (let i = 0; i < flat.length; i++) if (flat[i] != getChild(e, i)) { same = false; break; }
    if (same) return e;
  }
  return nodeAt(e, F_OP) == OP_AND ? mkAnd(flat) : mkOr(flat);
}
export function dedupById(list: Array<i32>): Array<i32> {
  let out = new Array<i32>();
  for (let i = 0; i < list.length; i++) {
    let id = getid(list[i]); let seen = false;
    for (let j = 0; j < out.length; j++) if (getid(out[j]) == id) { seen = true; break; }
    if (!seen) out.push(list[i]);
  }
  return out;
}

// ---------- sha8 constructor (now lazy — same code, lazy mk* ) ----------
function rotr(arr: Array<i32>, k: i32): Array<i32> {
  let w = arr.length; let out = new Array<i32>(w);
  for (let i = 0; i < w; i++) out[i] = arr[((i - k) % w + w) % w];
  return out;
}
function shr(arr: Array<i32>, k: i32, t: i32): Array<i32> {
  let w = arr.length; let out = new Array<i32>(w);
  for (let i = 0; i < w; i++) out[i] = i < k ? mkZero(t) : arr[i - k];
  return out;
}
function ch(x: Array<i32>, y: Array<i32>, z: Array<i32>): Array<i32> {
  let out = new Array<i32>(x.length);
  for (let i = 0; i < x.length; i++) out[i] = mkXor(mkAnd([x[i], y[i]]), mkAnd([mkNot(x[i]), z[i]]));
  return out;
}
function maj(x: Array<i32>, y: Array<i32>, z: Array<i32>): Array<i32> {
  let out = new Array<i32>(x.length);
  for (let i = 0; i < x.length; i++) out[i] = mkXor(mkXor(mkAnd([x[i], y[i]]), mkAnd([x[i], z[i]])), mkAnd([y[i], z[i]]));
  return out;
}
function addArr(a: Array<i32>, b: Array<i32>, t: i32): Array<i32> {
  let w = a.length; let out = new Array<i32>(w);
  let carry: i32 = mkZero(t);
  for (let i = 0; i < w; i++) {
    let ab = mkXor(a[i], b[i]);
    out[i] = mkXor(ab, carry);
    carry = mkOr([mkAnd([a[i], b[i]]), mkAnd([carry, ab])]);
  }
  return out;
}
function addManyArrs(arrs: Array<Array<i32>>, t: i32): Array<i32> {
  let acc = arrs[0];
  for (let i = 1; i < arrs.length; i++) acc = addArr(acc, arrs[i], t);
  return acc;
}
function numToArr(num: i32, k: i32, t: i32): Array<i32> {
  let out = new Array<i32>(k);
  for (let i = 0; i < k; i++) out[i] = ((num >> i) & 1) ? mkOne(t) : mkZero(t);
  return out;
}
const K8: Array<i32> = [0x98, 0x91, 0xcf, 0xa5, 0x5b, 0xf1, 0xa4, 0xd5];
export function buildSha8(msgLen: i32, t: i32 = 1): i32 {
  let msg = new Array<i32>(msgLen);
  for (let i = 0; i < msgLen; i++) msg[i] = v();
  let L = msgLen;
  let kPad = (24 - ((L + 1) % 32) + 32) % 32;
  let padded = new Array<i32>();
  for (let i = 0; i < msg.length; i++) padded.push(msg[i]);
  padded.push(mkOne(t));
  for (let i = 0; i < kPad; i++) padded.push(mkZero(t));
  let lenBits = numToArr(L, 8, t);
  for (let i = 0; i < 8; i++) padded.push(lenBits[i]);
  let H = numToArr(0x67, 8, t);
  let K = new Array<Array<i32>>();
  for (let i = 0; i < 8; i++) K.push(numToArr(K8[i], 8, t));
  let nChunks = padded.length / 32;
  for (let chunk = 0; chunk < nChunks; chunk++) {
    let W = new Array<Array<i32>>();
    for (let i = 0; i < 4; i++) {
      let word = new Array<i32>(8);
      for (let j = 0; j < 8; j++) word[j] = padded[chunk * 32 + i * 8 + j];
      W.push(word);
    }
    for (let tt = 4; tt < 8; tt++) {
      let s1 = mkXorArr(mkXorArr(rotr(W[tt - 2], 4), rotr(W[tt - 2], 6)), shr(W[tt - 2], 2, t));
      let s0 = mkXorArr(mkXorArr(rotr(W[tt - 4], 2), rotr(W[tt - 4], 5)), shr(W[tt - 4], 1, t));
      W.push(addManyArrs([s1, W[tt - 3], s0, W[0]], t));
    }
    let a = H, b = rotr(H, 1), c2 = rotr(H, 2), d = rotr(H, 3);
    let e = rotr(H, 4), f = rotr(H, 5), g = rotr(H, 6), h = rotr(H, 7);
    for (let tt = 0; tt < 8; tt++) {
      let S1 = mkXorArr(mkXorArr(rotr(e, 3), rotr(e, 5)), rotr(e, 6));
      let T1 = addManyArrs([h, S1, ch(e, f, g), K[tt], W[tt]], t);
      let S0 = mkXorArr(mkXorArr(rotr(a, 2), rotr(a, 4)), rotr(a, 5));
      let T2 = addManyArrs([S0, maj(a, b, c2)], t);
      h = g; g = f; f = e; e = addArr(d, T1, t); d = c2; c2 = b; b = a; a = addArr(T1, T2, t);
    }
    H = addArr(H, a, t);
  }
  return H[0];
}
export function nodeCountExport(): i32 { return nodeCount; }

// ---------- memo ----------
const MEMO_SIZE: i32 = 1 << 20;
let memoKeyA = new Array<i32>(MEMO_SIZE);
let memoVal = new Array<i32>(MEMO_SIZE);
let memoDone = new Array<i32>(MEMO_SIZE);
let memoPos = new Array<Array<i32>>(MEMO_SIZE);
let memoNeg = new Array<Array<i32>>(MEMO_SIZE);
function memoClear(): void {
  for (let i = 0; i < MEMO_SIZE; i++) { memoKeyA[i] = -1; memoVal[i] = -1; memoDone[i] = 0; }
}
function memoHashFull(exp: i32, pos: Array<i32>, neg: Array<i32>, k: i32): i32 {
  let h: i32 = exp * 2654435761;
  for (let i = 0; i < pos.length; i++) h = (h ^ (pos[i] * 97)) * 31;
  for (let i = 0; i < neg.length; i++) h = (h ^ (neg[i] * 193)) * 31;
  h ^= (k + 2) * 101; h &= MEMO_SIZE - 1;
  return h < 0 ? -h : h;
}

// ---------- solver frames ----------
class AccFrame {
  stage: i32 = 0; parent: i32 = -1; childFrame: i32 = -1;
  state: i32 = ACC_ENTER; count: i32 = 0;
  inResult: Array<i32> = new Array<i32>(); inPos: Array<i32> = new Array<i32>(); inNeg: Array<i32> = new Array<i32>();
  pending: bool = false; pendingResult: i32 = -1;
  pendingPos: Array<i32> = new Array<i32>(); pendingNeg: Array<i32> = new Array<i32>();
  resumeChild: bool = false;
}
class Frame {
  exp: i32 = -1; k: i32 = -1; nesting: i32 = 0; state: i32 = ST_ENTER;
  pos: Array<i32> = new Array<i32>(); neg: Array<i32> = new Array<i32>();
  snapPos: Array<i32> = new Array<i32>(); snapNeg: Array<i32> = new Array<i32>();
  data: Array<i32> = new Array<i32>(); extra: Array<i32> = new Array<i32>();
  toSolve: Array<i32> = new Array<i32>();
  positions: Array<i32> = new Array<i32>(); limits: Array<i32> = new Array<i32>();
  count: i32 = 0; accStack: Array<AccFrame> = new Array<AccFrame>(); accHead: i32 = -1;
  accResultTmp: Array<i32> = new Array<i32>(); emptyAt: i32 = -1; orCount: i32 = 0;
  outResult: i32 = -1; outPos: Array<i32> = new Array<i32>(); outNeg: Array<i32> = new Array<i32>(); outCount: i32 = 0;
}
let frameStack = new Array<Frame>();
let solverDone: bool = false;
let topOutResult: i32 = -1; let topOutPos = new Array<i32>(); let topOutNeg = new Array<i32>();

function pushFrame(exp: i32, pos: Array<i32>, neg: Array<i32>, k: i32, nesting: i32): i32 {
  let f = new Frame(); f.exp = exp; f.k = k; f.nesting = nesting; f.state = ST_ENTER;
  f.pos = pos.slice(0); f.neg = neg.slice(0); frameStack.push(f); return frameStack.length - 1;
}
function incrementAtPosition(f: Frame, pos: i32): bool {
  if (f.positions.length == 0) return false;
  let j = pos;
  while (j >= 0) { f.positions[j]++; if (f.positions[j] > f.limits[j]) { f.positions[j] = 1; j--; } else return true; }
  for (let jj = pos + 1; jj < f.positions.length; jj++) f.positions[jj] = 1;
  return false;
}
function memoStore(f: Frame, result: i32, pos: Array<i32>, neg: Array<i32>): void {
  if (ctx.nomemo) return;
  let h = memoHashFull(f.exp, f.snapPos, f.snapNeg, f.k);
  memoKeyA[h] = f.exp; memoVal[h] = result; memoDone[h] = 0;
  memoPos[h] = pos.slice(0); memoNeg[h] = neg.slice(0);
}
function memoStoreUndef(f: Frame): void {
  if (ctx.nomemo) return;
  let h = memoHashFull(f.exp, f.snapPos, f.snapNeg, f.k);
  memoKeyA[h] = f.exp; memoVal[h] = -2; memoDone[h] = 1;
}
function memoMarkDone(f: Frame): void {
  if (ctx.nomemo) return;
  let h = memoHashFull(f.exp, f.snapPos, f.snapNeg, f.k);
  if (memoKeyA[h] == f.exp) memoDone[h] = 1;
}
function propagateYield(childFi: i32): void {
  let child = frameStack[childFi];
  if (childFi - 1 < 0) { topOutResult = child.outResult; topOutPos = child.outPos.slice(0); topOutNeg = child.outNeg.slice(0); return; }
  let parent = frameStack[childFi - 1];
  if (parent.state == ST_AND_ODOMETER) {
    if (parent.accHead >= 0) {
      let acc = parent.accStack[parent.accHead];
      acc.pending = true; acc.pendingResult = child.outResult;
      acc.pendingPos = child.outPos.slice(0); acc.pendingNeg = child.outNeg.slice(0);
    }
    return;
  }
  if (parent.state == ST_OR_YIELD || parent.state == ST_OR_K_UNDEF) {
    parent.outResult = child.outResult; parent.outPos = child.outPos.slice(0);
    parent.outNeg = child.outNeg.slice(0); parent.outCount = child.outCount; return;
  }
  topOutResult = child.outResult; topOutPos = child.outPos.slice(0); topOutNeg = child.outNeg.slice(0);
}
function stepAccTree(fi: i32): i32 {
  let f = frameStack[fi];
  if (ctx.stepOver) {
    let tp = f.pos.slice(0); let tn = f.neg.slice(0);
    for (let j = 0; j < f.toSolve.length; j++) {
      let x = getChild(f.toSolve[j], f.positions[j] - 1);
      if (contradicts(x, tp, tn)) { ctx.cutoffs++; f.emptyAt = j; return 3; }
    }
  }
  if (f.accHead == -1 && f.accStack.length == 0) {
    let root = new AccFrame(); root.stage = 0; root.parent = -1; root.state = ACC_ENTER;
    root.inResult = new Array<i32>(); root.inPos = f.pos.slice(0); root.inNeg = f.neg.slice(0);
    f.accStack.push(root); f.accHead = 0;
  }
  let ai = f.accHead; if (ai < 0) return 2;
  let acc = f.accStack[ai];
  if (acc.state == ACC_ENTER) {
    if (acc.stage >= f.toSolve.length) {
      f.accResultTmp = acc.inResult.slice(0); f.outPos = acc.inPos.slice(0); f.outNeg = acc.inNeg.slice(0);
      f.accStack.pop(); f.accHead = f.accStack.length - 1; return 1;
    }
    let x = f.toSolve[acc.stage];
    if (!ctx.disabelGenVal) {
      if (contradicts(x, acc.inPos, acc.inNeg)) {
        ctx.cutoffs++; f.accStack.pop(); f.accHead = f.accStack.length - 1;
        if (f.accHead < 0) { f.emptyAt = acc.stage; return 3; }
        return 0;
      }
      if (isGenVal(x)) addPos(acc.inPos, x); else if (isGenNotVal(x)) addNeg(acc.inNeg, x);
    }
    acc.childFrame = pushFrame(x, acc.inPos.slice(0), acc.inNeg.slice(0), f.positions[acc.stage], f.nesting + 1);
    acc.state = ACC_WAIT_CHILD; return 0;
  }
  if (acc.state == ACC_WAIT_CHILD) {
    if (acc.pending) {
      acc.pending = false; acc.count++;
      let newResult = dedupById(acc.inResult.concat([acc.pendingResult]));
      let newPos = acc.inPos.slice(0); mergeInto(acc.pendingPos, newPos);
      let newNeg = acc.inNeg.slice(0); mergeInto(acc.pendingNeg, newNeg);
      let nxt = new AccFrame(); nxt.stage = acc.stage + 1; nxt.parent = ai; nxt.state = ACC_ENTER;
      nxt.inResult = newResult; nxt.inPos = newPos; nxt.inNeg = newNeg;
      f.accStack.push(nxt); f.accHead = f.accStack.length - 1; acc.resumeChild = true; return 0;
    }
    if (frameStack.length - 1 == fi) {
      if (acc.count == 0 && ctx.stepOver) { ctx.cutoffs++; f.emptyAt = acc.stage; f.accStack.pop(); f.accHead = f.accStack.length - 1; return 3; }
      f.accStack.pop(); f.accHead = f.accStack.length - 1;
      if (f.accHead < 0) return 2;
      return 0;
    }
    return 0;
  }
  return 0;
}
export function solveInit(root: i32): void {
  frameStack = new Array<Frame>(); solverDone = false;
  let den = denot(root);
  pushFrame(den, new Array<i32>(), new Array<i32>(), -1, 0);
  ctx.steps = 0; ctx.ticks = 0; ctx.cutoffs = 0; ctx.hits = 0;
}
export function solveStep(): i32 {
  if (solverDone) return 2;
  if (frameStack.length == 0) { solverDone = true; return 2; }
  let fi = frameStack.length - 1; let f = frameStack[fi];
  if (f.state == ST_ENTER) {
    ctx.ticks++;
    if ((ctx.ticks % ctx.reportRate) == 0) postMessage("steps = " + ctx.steps.toString() + ", ticks = " + ctx.ticks.toString());
    if (ctx.interrupt) throw new Error("interrupted!");
    f.snapPos = f.pos.slice(0); f.snapNeg = f.neg.slice(0);
    if (!ctx.nomemo) {
      let h = memoHashFull(f.exp, f.snapPos, f.snapNeg, f.k);
      if (memoKeyA[h] == f.exp && memoVal[h] == -2) { frameStack.pop(); return 0; }
      if (memoKeyA[h] == f.exp && memoDone[h] == 1 && memoVal[h] >= 0) {
        ctx.hits++; f.outResult = memoVal[h];
        f.outPos = memoPos[h] ? memoPos[h].slice(0) : f.pos.slice(0);
        f.outNeg = memoNeg[h] ? memoNeg[h].slice(0) : f.neg.slice(0);
        propagateYield(fi); return 1;
      }
      memoKeyA[h] = f.exp; memoVal[h] = -1; memoDone[h] = 0;
    }
    ctx.steps++;
    if (nodeAt(f.exp, F_OP) == OP_VAR) {
      if (includes(f.neg, nodeAt(f.exp, F_ID))) { memoStoreUndef(f); frameStack.pop(); return 0; }
      if (!includes(f.pos, nodeAt(f.exp, F_ID))) f.pos.push(nodeAt(f.exp, F_ID));
      f.outResult = f.exp; f.outPos = f.pos.slice(0); f.outNeg = f.neg.slice(0); f.outCount = 0;
      memoStore(f, f.outResult, f.outPos, f.outNeg); propagateYield(fi); return 1;
    }
    if (nodeAt(f.exp, F_OP) == OP_NOT) {
      let inner = getChild(f.exp, 0);
      if (nodeAt(inner, F_OP) != OP_VAR) throw new Error("needs denot!");
      if (includes(f.pos, nodeAt(inner, F_ID))) { memoStoreUndef(f); frameStack.pop(); return 0; }
      if (!includes(f.neg, nodeAt(inner, F_ID))) f.neg.push(nodeAt(inner, F_ID));
      f.outResult = f.exp; f.outPos = f.pos.slice(0); f.outNeg = f.neg.slice(0); f.outCount = 0;
      memoStore(f, f.outResult, f.outPos, f.outNeg); propagateYield(fi); return 1;
    }
    f.data = new Array<i32>();
    // sort lazily, only when solver actually needs ordered data
    sortChildrenInPlace(f.exp);
    for (let i = 0; i < getChildCount(f.exp); i++) f.data.push(getChild(f.exp, i));
    f.state = nodeAt(f.exp, F_OP) == OP_AND ? ST_AND_INIT : ST_OR_K_UNDEF;
    if (nodeAt(f.exp, F_OP) == OP_OR) {
      for (let i = 0; i < f.pos.length; i++) if (includes(f.neg, f.pos[i])) throw new Error("prefix poisoned");
    }
    return 0;
  }
  if (f.state == ST_AND_INIT) {
    f.extra = new Array<i32>();
    for (let i = 0; i < f.data.length; i++) if (isSomeVal(f.data[i])) f.extra.push(f.data[i]);
    for (let i = 0; i < f.extra.length; i++) {
      let x = f.extra[i];
      if (contradicts(x, f.pos, f.neg)) { memoStoreUndef(f); frameStack.pop(); return 0; }
      if (isVal(x)) addPos(f.pos, x); else if (isNotVal(x)) addNeg(f.neg, x);
    }
    f.toSolve = new Array<i32>();
    for (let i = 0; i < f.data.length; i++) if (!isSomeVal(f.data[i])) {
      let x = f.data[i];
      if (nodeAt(x, F_OP) == OP_AND) f.toSolve.push(syntheticOr(x)); else f.toSolve.push(x);
    }
    if (!ctx.disabelGenVal) {
      let tp = f.pos.slice(0); let tn = f.neg.slice(0);
      for (let i = 0; i < f.data.length; i++) {
        let x = f.data[i];
        if (contradicts(x, tp, tn)) { ctx.cutoffs++; frameStack.pop(); return 0; }
        if (isGenVal(x)) addPos(tp, x); else if (isGenNotVal(x)) addNeg(tn, x);
      }
    }
    f.positions = new Array<i32>(f.toSolve.length); f.limits = new Array<i32>(f.toSolve.length);
    for (let i = 0; i < f.toSolve.length; i++) { f.positions[i] = 1; f.limits[i] = getChildCount(f.toSolve[i]); }
    f.count = 0; f.accStack = new Array<AccFrame>(); f.accHead = -1; f.state = ST_AND_ODOMETER;
    return 0;
  }
  if (f.state == ST_AND_ODOMETER) {
    let r = stepAccTree(fi);
    if (r == 1) {
      let all = new Array<i32>();
      for (let i = 0; i < f.extra.length; i++) all.push(f.extra[i]);
      for (let i = 0; i < f.accResultTmp.length; i++) all.push(f.accResultTmp[i]);
      let combined = mkAnd(all); let comp = compactify(combined);
      let compData = new Array<i32>();
      for (let i = 0; i < getChildCount(comp); i++) compData.push(getChild(comp, i));
      let ded = dedupById(compData); let resexp = mkAnd(ded);
      f.count++; ctx.ticks++; f.outResult = resexp;
      memoStore(f, resexp, f.outPos, f.outNeg); propagateYield(fi); return 1;
    }
    if (r == 2) {
      if (!incrementAtPosition(f, f.positions.length - 1)) {
        if (f.count == 0) { ctx.ticks++; memoStoreUndef(f); }
        memoMarkDone(f); frameStack.pop(); return 0;
      }
      f.accStack = new Array<AccFrame>(); f.accHead = -1; return 0;
    }
    if (r == 3) {
      if (!incrementAtPosition(f, f.emptyAt)) {
        if (f.count == 0) { ctx.ticks++; memoStoreUndef(f); }
        memoMarkDone(f); frameStack.pop(); return 0;
      }
      f.accStack = new Array<AccFrame>(); f.accHead = -1; return 0;
    }
    return 0;
  }
  if (f.state == ST_OR_K_UNDEF) {
    if (f.k == -1) {
      let s = syntheticAnd(f.exp); f.state = ST_OR_YIELD; f.orCount = 0;
      pushFrame(s, f.pos.slice(0), f.neg.slice(0), f.k, f.nesting + 1); return 0;
    }
    let child = f.data[f.k - 1];
    let wrapped = nodeAt(child, F_OP) == OP_OR ? syntheticAnd(child) : child;
    f.state = ST_OR_YIELD; f.orCount = 0;
    pushFrame(wrapped, f.pos.slice(0), f.neg.slice(0), 1, f.nesting + 1); return 0;
  }
  if (f.state == ST_OR_YIELD) {
    ctx.ticks++; memoStore(f, f.outResult, f.outPos, f.outNeg); memoMarkDone(f); frameStack.pop(); return 1;
  }
  frameStack.pop(); return 0;
}
export function getOutResult(): i32 { return topOutResult; }
export function getOutPosLen(): i32 { return topOutPos.length; }
export function getOutNegLen(): i32 { return topOutNeg.length; }
export function getOutPosAt(i: i32): i32 { return topOutPos[i]; }
export function getOutNegAt(i: i32): i32 { return topOutNeg[i]; }
export function getSteps(): i32 { return ctx.steps; }
export function getTicks(): i32 { return ctx.ticks; }
export function getHits(): i32 { return ctx.hits; }