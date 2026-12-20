// The code comparison job, run by .github/workflows/similarity.yml (or by hand against a local site).
//
//   RUN_ID      the run the site created
//   CALLBACK    the site's origin; only HackVerify's own hosts are accepted (and localhost with ALLOW_LOCAL=1)
//   JOB_SECRET  shared with the site; every request is signed with it
//
// It asks the site for the work, clones each repo (code files only), compares, and posts the findings back.
// Nothing about the repos or findings is printed: the logs of a public repo's Actions runs are public.
import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { compare } from "./compare.mjs";
import { MAX_FILE_BYTES, SPARSE_PATTERNS, comparedFiles, inSkippedDir, looksGenerated } from "./files.mjs";
import { demoChecks } from "./demos.mjs";
import { MANIFEST_PATTERNS, isManifest, sdkEvidence, sponsorChecks } from "./sponsor.mjs";
import { fingerprints } from "./fingerprint.mjs";
import { CODE_PATHSPECS, codeHistory } from "./history.mjs";

const run = promisify(execFile);
const { RUN_ID, CALLBACK, JOB_SECRET, ALLOW_LOCAL } = process.env;
const CLONES_AT_ONCE = 6;
const CLONE_SECONDS = 120;
// A repo's files read at most, so one giant repo can't stall the job.
const MAX_FILES_PER_REPO = 3000;

let checked = false;

function checkInputs() {
  if (!RUN_ID || !/^[0-9a-f-]{36}$/.test(RUN_ID)) throw new Error("bad RUN_ID");
  if (!JOB_SECRET) throw new Error("JOB_SECRET missing");
  const ok =
    /^https:\/\/([a-z0-9-]+\.)?hackverify\.pages\.dev$/.test(CALLBACK ?? "") ||
    (ALLOW_LOCAL === "1" && /^http:\/\/localhost:\d+$/.test(CALLBACK ?? ""));
  if (!ok) throw new Error("CALLBACK must be a HackVerify host");
  checked = true;
}

async function site(path, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", JOB_SECRET).update(`${t}.${RUN_ID}.${text}`).digest("hex");
  const res = await fetch(`${CALLBACK}/api/jobs/similarity/${RUN_ID}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "X-HV-Signature": `t=${t},v1=${sig}` },
    body: body === undefined ? undefined : text,
  });
  if (!res.ok) throw new Error(`site answered ${res.status} for ${path || "/"}`);
  return res.json();
}

// No background upkeep (gc, commit graphs): it would still be writing when the folder is deleted.
const QUIET = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "fetch.writeCommitGraph=false"];
const git = (args, cwd) =>
  run("git", [...QUIET, ...args], { cwd, timeout: CLONE_SECONDS * 1000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

// Why repos were skipped, as counts for the log and the site.
const skips = { clone: 0, empty: 0, no_commit_before: 0, error: 0 };

// One repo's code as fingerprints: at its newest commit, or (with before) its last commit before that time.
// A project's own repo (no before) also gets its history (lines of code added per hour, see history.mjs) and where
// its code shows each known sponsor tech (sponsor.mjs), which needs its dependency files too.
async function readRepo(key, before) {
  const dir = await mkdtemp(join(tmpdir(), "hv-"));
  try {
    try {
      // The history reads every code file's past versions, so a project's repo comes with its small files in one go
      // (fetching them one by one later is several times slower). Older repos only need one commit's.
      const filter = before ? "blob:none" : "blob:limit=300k";
      await git(["clone", "--quiet", `--filter=${filter}`, "--no-checkout", `https://github.com/${key}.git`, dir]);
    } catch {
      // Deleted, private, renamed away, or too slow.
      skips.clone++;
      return null;
    }
    // An empty repo has no HEAD.
    const rev = await (before ? git(["rev-list", "-1", `--before=${before}`, "HEAD"], dir) : git(["rev-parse", "HEAD"], dir))
      .then((r) => r.stdout.trim())
      .catch(() => "empty");
    if (rev === "empty") {
      skips.empty++;
      return null;
    }
    if (!/^[0-9a-f]{40}$/.test(rev)) {
      skips.no_commit_before++;
      return null;
    }
    const date = (await git(["log", "-1", "--format=%cI", rev], dir)).stdout.trim();
    await git(["sparse-checkout", "set", "--no-cone", ...(before ? [] : MANIFEST_PATTERNS), ...SPARSE_PATTERNS], dir);
    await git(["checkout", "--quiet", rev], dir);
    // Every path, from the commit itself (the sparse checkout only has code files).
    const every = (await git(["ls-tree", "-r", "--name-only", rev], dir)).stdout.split("\n").filter(Boolean);
    const paths = comparedFiles(every).slice(0, MAX_FILES_PER_REPO);
    const files = [];
    const texts = []; // a project's code, for the sponsor check
    for (const path of paths) {
      const full = join(dir, path);
      const info = await lstat(full).catch(() => null);
      // Never follow links out of the repo.
      if (!info || !info.isFile() || info.size > MAX_FILE_BYTES) continue;
      const text = await readFile(full, "utf8");
      if (looksGenerated(text)) continue;
      const fps = fingerprints(text, path);
      if (fps.length) files.push({ path, fps });
      if (!before) texts.push({ path, text });
    }
    let history = null;
    let sdks = null;
    if (!before) {
      const manifests = [];
      for (const path of every.filter((p) => isManifest(p) && !inSkippedDir(p)).slice(0, 50)) {
        const info = await lstat(join(dir, path)).catch(() => null);
        if (info && info.isFile() && info.size <= MAX_FILE_BYTES) manifests.push({ path, text: await readFile(join(dir, path), "utf8") });
      }
      sdks = sdkEvidence({ manifests, code: texts, paths: every });
      history = await git(["log", "--no-merges", "--no-renames", "--format=@%at %ct", "--numstat", rev, "--", ...CODE_PATHSPECS], dir)
        .then((r) => codeHistory(r.stdout, every))
        .catch(() => null);
    }
    return { key, owner: key.split("/")[0], commit: rev, commit_date: date, files, history, sdks };
  } catch (e) {
    skips.error++;
    // Local debugging only; Actions logs are public.
    if (process.env.DEBUG_SKIPS) console.error("skip", key, String(e.message).split("\n").slice(0, 2).join(" | "));
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

// Each project's code history and sponsor tech checks, as findings of their own (context, not flags).
function histories(docs, projects) {
  const byKey = new Map(docs.map((d) => [d.key.toLowerCase(), d]));
  return projects.flatMap((p) => {
    const doc = p.key ? byKey.get(p.key.toLowerCase()) : undefined;
    const out = [];
    if (doc?.history) out.push({ project_id: p.id, kind: "code_history", strength: "info", details: { ...doc.history, repo: doc.key, commit: doc.commit } });
    // repo null: nothing to look in (no repo, or it couldn't be read), so "not found" means nothing.
    const checks = p.built_with ? sponsorChecks(p.built_with, doc?.sdks ?? null) : [];
    if (checks.length) out.push({ project_id: p.id, kind: "built_with", strength: "info", details: { checks, repo: doc ? doc.key : null, commit: doc?.commit ?? null } });
    return out;
  });
}

async function main() {
  checkInputs();
  const work = await site("");
  // Local tuning only: DOCS_CACHE keeps the fingerprints, so a second run compares without cloning again.
  if (process.env.DOCS_CACHE) {
    const cached = await readFile(process.env.DOCS_CACHE, "utf8").then(JSON.parse).catch(() => null);
    if (cached) {
      const findings = [...compare(cached, work.projects), ...histories(cached, work.projects), ...(await demoChecks(work.projects))];
      console.log(`${findings.length} findings (from cache)`);
      await site("/results", { findings, stats: { repos: cached.length, read: cached.length, skipped: 0, skips, files: 0 } });
      return;
    }
  }
  // Every repo once: projects at their newest commit, older repos as they were before hacking started.
  const jobs = new Map();
  for (const p of work.projects) if (p.key) jobs.set(p.key.toLowerCase(), { key: p.key, before: null });
  for (const p of work.projects) {
    for (const o of p.older) if (!jobs.has(o.key.toLowerCase())) jobs.set(o.key.toLowerCase(), { key: o.key, before: work.start });
  }
  const list = [...jobs.values()].filter((j) => /^[\w.-]+\/[\w.-]+$/.test(j.key));
  console.log(`${work.projects.length} projects, ${list.length} repos to read`);

  const docs = [];
  let done = 0;
  let skipped = 0;
  let next = 0;
  let lastReport = Date.now();
  await Promise.all(
    Array.from({ length: CLONES_AT_ONCE }, async () => {
      while (next < list.length) {
        const job = list[next++];
        const doc = await readRepo(job.key, job.before);
        if (doc) docs.push(doc);
        else skipped++;
        done++;
        if (Date.now() - lastReport > 15_000) {
          lastReport = Date.now();
          await site("/progress", { done, total: list.length }).catch(() => {});
        }
      }
    }),
  );
  console.log(`read ${docs.length} repos, skipped ${skipped}: ${JSON.stringify(skips)}`);

  if (process.env.DOCS_CACHE) await writeFile(process.env.DOCS_CACHE, JSON.stringify(docs));
  const findings = [...compare(docs, work.projects), ...histories(docs, work.projects), ...(await demoChecks(work.projects))];
  console.log(`${findings.length} findings`);
  await site("/results", {
    findings,
    stats: { repos: list.length, read: docs.length, skipped, skips, files: docs.reduce((n, d) => n + d.files.length, 0) },
  });
}

main().catch(async (e) => {
  console.error(e.message);
  if (checked) await site("/failed", { error: String(e.message).slice(0, 200) }).catch(() => {});
  process.exit(1);
});
