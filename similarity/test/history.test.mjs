import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_BUCKETS, codeHistory } from "../history.mjs";

const H = 3600;

test("adds code lines per hour, by the earlier of author and committer dates", () => {
  const log = [
    `@${100 * H + 5} ${105 * H}`, // rebased: authored at hour 100
    "", "120\t0\tsrc/app.js", "30\t2\tsrc/util.py", "9\t0\tpackage-lock.json", "-\t-\tlogo.png",
    `@${101 * H} ${101 * H + 60}`,
    "", "50\t10\tsrc/app.js", "400\t0\tnode_modules/x/index.js",
  ].join("\n");
  const h = codeHistory(log, ["src/app.js", "src/util.py", "package-lock.json"]);
  assert.equal(h.commits, 2);
  assert.equal(h.lines, 200);
  assert.deepEqual(h.hours, [[100, 150], [101, 50]]);
});

test("files gone from the repo still count if they're code", () => {
  const h = codeHistory([`@${10 * H} ${10 * H}`, "", "70\t0\told/main.go", "5\t0\tdist/app.min.js"].join("\n"), ["README.md"]);
  assert.deepEqual(h.hours, [[10, 70]]);
});

test("app shells generated next to a Flutter app don't count", () => {
  const head = ["pubspec.yaml", "lib/main.dart", "android/app/src/main/kotlin/MainActivity.kt"];
  const log = [`@${H} ${H}`, "", "40\t0\tlib/main.dart", "300\t0\tandroid/app/src/main/kotlin/MainActivity.kt"].join("\n");
  assert.equal(codeHistory(log, head).lines, 40);
});

test("a long history becomes days, and the oldest days one bucket", () => {
  const log = Array.from({ length: 2000 }, (_, i) => `@${(i + 1) * 5 * H} ${(i + 1) * 5 * H}\n\n1\t0\ta.js`).join("\n");
  const h = codeHistory(log, ["a.js"]);
  assert.ok(h.hours.length <= MAX_BUCKETS);
  assert.equal(h.hours.reduce((n, [, x]) => n + x, 0), 2000);
  assert.ok(h.hours.every(([hour], i) => i === 0 || hour % 24 === 0));
});
