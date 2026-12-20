import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compare } from "../compare.mjs";
import { fingerprints } from "../fingerprint.mjs";
import { tokenize } from "../tokenize.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const doc = (key, files) => ({
  key,
  owner: key.split("/")[0],
  commit: "c0ffee",
  commit_date: "2024-01-01T00:00:00Z",
  files: Object.entries(files).map(([path, text]) => ({ path, fps: fingerprints(text, path) })),
});

// What a team hiding reused code might do: rename things, rewrite comments, reformat.
function disguise(text) {
  const renames = { compare: "matchUp", docs: "repos", projects: "entries", owners: "authors", postings: "index",
    findings: "results", targets: "against", hits: "found", evidence: "proof", share: "ratio", blocks: "groupLines",
    merge: "joinRanges", byFile: "perFile", ranges: "spans", lines: "rows", sorted: "ordered", last: "prev" };
  let out = text.replace(/\/\/[^\n]*/g, "// changed this a bit");
  for (const [from, to] of Object.entries(renames)) out = out.replace(new RegExp(`\\b${from}\\b`, "g"), to);
  return out.replace(/\n {2}/g, "\n    ").replace(/;\n/g, ";\n\n");
}

test("tokens ignore comments, names, strings and spacing", () => {
  const a = tokenize("const total = price * 2; // add tax\n", "a.js").tokens;
  const b = tokenize("/* sum */ const  sum=cost*7;", "b.js").tokens;
  assert.deepEqual(a, b);
  const py = tokenize('def f(x):\n    """docs"""\n    return x + 1  # one\n', "a.py").tokens;
  assert.deepEqual(py, ["def", "I", "(", "I", ")", ":", "S", "return", "I", "+", "N"]);
});

test("a disguised copy of an older repo is found, with its lines", () => {
  const original = read("similarity/compare.mjs");
  const older = doc("alice/old-hack", { "lib/engine.mjs": original, "README.js": "export const x = 1;" });
  const project = doc("alice/new-hack", { "src/core.mjs": disguise(original), "src/app.mjs": read("similarity/fingerprint.mjs") });
  const findings = compare([older, project], [
    { id: 1, key: "alice/new-hack", members: ["alice"], older: [{ key: "alice/old-hack", source: "member_repo" }] },
  ]);
  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.kind, "code_match_older");
  assert.equal(f.details.files[0].file, "src/core.mjs");
  assert.equal(f.details.files[0].other_file, "lib/engine.mjs");
  assert.ok(f.details.lines > 100, `matched ${f.details.lines} lines`);
  assert.equal(f.strength, "strong");
});

test("starter code many owners share doesn't count", () => {
  const starter = read("similarity/compare.mjs");
  const fresh = read("similarity/tokenize.mjs");
  const docs = [
    doc("alice/old-hack", { "src/starter.mjs": starter }),
    doc("alice/new-hack", { "src/starter.mjs": starter, "src/mine.mjs": fresh }),
    doc("bob/thing", { "starter.mjs": starter }),
    doc("carol/thing", { "starter.mjs": starter }),
    doc("dan/thing", { "starter.mjs": starter }),
  ];
  const findings = compare(docs, [
    { id: 1, key: "alice/new-hack", members: ["alice"], older: [{ key: "alice/old-hack", source: "member_repo" }] },
  ]);
  assert.deepEqual(findings, []);
});

test("two teams' projects sharing code are both flagged; a team's own projects aren't", () => {
  const copied = read("similarity/compare.mjs");
  const own = read("similarity/fingerprint.mjs");
  const docs = [
    doc("alice/hack", { "a.mjs": copied, "own.mjs": own }),
    doc("bob/hack", { "b.mjs": disguise(copied) }),
    doc("alice/hack2", { "c.mjs": own }),
  ];
  const findings = compare(docs, [
    { id: 1, key: "alice/hack", members: ["alice"], older: [] },
    { id: 2, key: "bob/hack", members: ["bob"], older: [] },
    { id: 3, key: "alice/hack2", members: ["alice"], older: [] },
  ]);
  const pairs = findings.map((f) => `${f.project_id}->${f.details.other_project_id}`).sort();
  assert.deepEqual(pairs, ["1->2", "2->1"]);
  assert.ok(findings.every((f) => f.kind === "code_shared_project"));
});

test("code three teams of the event share (sponsor samples) doesn't count", () => {
  const sample = read("similarity/compare.mjs");
  const docs = ["alice", "bob", "carol"].map((o) => doc(`${o}/hack`, { "lib/sample.mjs": sample }));
  const findings = compare(docs, ["alice", "bob", "carol"].map((o, i) => ({ id: i + 1, key: `${o}/hack`, members: [o], older: [] })));
  assert.deepEqual(findings, []);
});

test("scattered fragments don't add up to a match", () => {
  // 40 unrelated files that each share one short line pattern with the older repo.
  const snippet = "const result = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } });\n";
  const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}.js`, `function f${i}(a, b) { return a * ${i} + b; }\n${snippet}`]));
  const docs = [doc("alice/old", { "x.js": snippet.repeat(3) }), doc("alice/new", files)];
  const findings = compare(docs, [{ id: 1, key: "alice/new", members: ["alice"], older: [{ key: "alice/old", source: "member_repo" }] }]);
  assert.deepEqual(findings, []);
});
