// Winnowing (Schleimer, Wilkerson and Aiken, 2003; what MOSS uses): hash every run of K tokens, then keep the
// smallest hash in each window of W runs. Any match of at least K + W - 1 tokens shares a kept hash.
import { tokenize } from "./tokenize.mjs";

export const K = 12;
export const W = 6;

// Token text -> small number, shared by every file, so hashing works on numbers.
const ids = new Map();
const idOf = (t) => {
  let id = ids.get(t);
  if (id === undefined) {
    id = ids.size + 1;
    ids.set(t, id);
  }
  return id;
};

// Two 32-bit hashes put together into one 53-bit number, so collisions across millions of runs stay rare.
function hashRun(seq, start) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let j = start; j < start + K; j++) {
    a = Math.imul(a ^ seq[j], 0x01000193);
    b = Math.imul(b ^ seq[j], 0x5bd1e995) ^ (b >>> 15);
  }
  return (a >>> 0) * 2097152 + ((b >>> 0) >>> 11);
}

// [{hash, line}] for one file: the line is where the run starts.
export function fingerprints(text, path) {
  const { tokens, lines } = tokenize(text, path);
  if (tokens.length < K) return [];
  const seq = tokens.map(idOf);
  const runs = seq.length - K + 1;
  const hashes = new Array(runs);
  for (let i = 0; i < runs; i++) hashes[i] = hashRun(seq, i);
  const kept = [];
  let last = -1;
  for (let start = 0; start + W <= runs; start++) {
    // Rightmost smallest hash in the window, recorded once per position.
    let best = start;
    for (let j = start + 1; j < start + W; j++) if (hashes[j] <= hashes[best]) best = j;
    if (best !== last) {
      kept.push({ hash: hashes[best], line: lines[best] });
      last = best;
    }
  }
  if (runs < W) {
    let best = 0;
    for (let j = 1; j < runs; j++) if (hashes[j] <= hashes[best]) best = j;
    kept.push({ hash: hashes[best], line: lines[best] });
  }
  return kept;
}
