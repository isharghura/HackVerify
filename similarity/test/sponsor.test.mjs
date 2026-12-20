import assert from "node:assert/strict";
import { test } from "node:test";
import { listed, sdkEvidence, sponsorChecks } from "../sponsor.mjs";

const repo = (files) => {
  const entries = Object.entries(files);
  return {
    manifests: entries.filter(([p]) => /package\.json|requirements|go\.mod|pom\.xml/.test(p)).map(([path, text]) => ({ path, text })),
    code: entries.filter(([p]) => /\.(js|ts|py|c|ino)$/.test(p)).map(([path, text]) => ({ path, text })),
    paths: entries.map(([p]) => p),
  };
};

test("only tags naming known sponsor tech are checked, once each", () => {
  const names = listed(["React", "OpenAI", "gpt-4", "Python", "Google Gemini", "mongodb"]).map((l) => l.sdk.name);
  assert.deepEqual(names, ["OpenAI", "Google Gemini", "MongoDB"]);
});

test("a dependency, an import and an API address are each found, with file and line", () => {
  const ev = sdkEvidence(repo({
    "web/package.json": JSON.stringify({ name: "openai-demo", dependencies: { react: "18", "@google/generative-ai": "^0.2" } }, null, 2),
    "api/requirements.txt": "flask==3\npymongo>=4.6\n",
    "api/app.py": "import os\nfrom pymongo import MongoClient\n",
    "web/src/ai.js": "const r = await fetch('https://api.openai.com/v1/chat/completions')\n",
  }));
  assert.deepEqual(ev["Google Gemini"], [{ how: "dependency", file: "web/package.json", line: 5, what: "@google/generative-ai" }]);
  assert.deepEqual(ev.MongoDB.map((f) => [f.how, f.file, f.line]), [["dependency", "api/requirements.txt", 2], ["import", "api/app.py", 2]]);
  assert.deepEqual(ev.OpenAI, [{ how: "api", file: "web/src/ai.js", line: 1, what: "api.openai.com" }]);
});

test("a package's own name or description isn't a dependency", () => {
  const ev = sdkEvidence(repo({ "package.json": JSON.stringify({ name: "openai", description: "uses openai and mongodb" }) }));
  assert.equal(ev.OpenAI, undefined);
  assert.equal(ev.MongoDB, undefined);
});

test("prefixes, scoped imports and hardware", () => {
  const ev = sdkEvidence(repo({
    "pom.xml": "<dependency><artifactId>x</artifactId></dependency>",
    "go.mod": "require github.com/aws/aws-sdk-go-v2 v1.2.0\n",
    "src/up.ts": "import { S3Client } from '@aws-sdk/client-s3';\n",
    "fw/main.c": "#include <sys/neutrino.h>\n",
    "sketch/sketch.ino": "void setup() {}\n",
  }));
  assert.deepEqual(ev.AWS.map((f) => f.how), ["dependency", "import"]);
  assert.equal(ev.QNX[0].how, "code");
  assert.equal(ev.Arduino[0].how, "file");
});

test("a listed tag with nothing in the code comes back empty", () => {
  const checks = sponsorChecks(["Twilio", "Auth0"], sdkEvidence(repo({ "src/app.js": "import auth0 from 'auth0'\n" })));
  assert.deepEqual(checks.map((c) => [c.name, c.found.length]), [["Twilio", 0], ["Auth0", 1]]);
  assert.deepEqual(sponsorChecks(["Twilio"], null), [{ tag: "Twilio", name: "Twilio", found: [] }]);
});

test("Python's from-import form and QNX's build files", () => {
  const ev = sdkEvidence(repo({
    "Gemini/search.py": "import os\nfrom google import genai\n",
    "QNX-Code/main-build/Makefile": "PLATFORM ?= aarch64le\nCC = qcc -Vgcc_nto$(PLATFORM)\n",
  }));
  assert.deepEqual(ev["Google Gemini"], [{ how: "import", file: "Gemini/search.py", line: 2, what: "google.genai" }]);
  assert.equal(ev.QNX, undefined); // build files only count when read as such, below
  const ev2 = sdkEvidence({ manifests: [{ path: "QNX-Code/main-build/Makefile", text: "PLATFORM ?= aarch64le\nCC = qcc -Vgcc_nto$(PLATFORM)\n" }], code: [], paths: [] });
  assert.deepEqual(ev2.QNX.map((f) => [f.how, f.line]), [["build", 2]]);
  const ev3 = sdkEvidence({ manifests: [{ path: "Makefile", text: "openai:\n\tpython run.py\n" }], code: [], paths: [] });
  assert.equal(ev3.OpenAI, undefined);
});
