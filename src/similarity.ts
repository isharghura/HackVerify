import { now } from "./env";
import { repoFromGithubLink } from "./links";

// Code comparison (#55). Free Workers get 10 ms of CPU, far too little to compare code, so the work runs in a
// GitHub Actions job of this (public) repo: similarity/run.mjs. The site starts it, hands it the work list and
// takes its findings; every request from the job is signed with SIMILARITY_JOB_SECRET.

export const GITHUB_REPO = "isharghura/HackVerify";
const WORKFLOW = "similarity.yml";
// Older repos and their code are taken from at least this long before hacking started: a check's start is often
// when submissions opened, and teams push hackathon work on the event's first night.
export const MARGIN_DAYS = 2;
// Repos per team member compared, newest first.
const REPOS_PER_MEMBER = 10;
// A run that hasn't reported for this long has died.
export const STALE_MINUTES = 30;
// A finished run is reused for this long, unless the gallery was read again since.
export const RUN_REUSE_HOURS = 24;
const SIGNATURE_SECONDS = 600;

// code_history isn't a flag: it's each project's lines of code added per hour (see similarity/history.mjs),
// shown as a timeline. It lives with the code findings so each run replaces it.
// built_with (sponsor tech the project lists, found in its code or not) and demo_check (whether its "Try it out"
// links load) are context too, from the same job.
export const CODE_KINDS = ["code_match_older", "code_shared_project", "code_history", "built_with", "demo_check"];

export type Run = {
  id: string;
  hackathon: string;
  status: "queued" | "running" | "done" | "failed";
  snapshot_at: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  done: number;
  total: number;
  stats: string | null;
  error: string | null;
};

export async function latestRun(db: D1Database, hackathon: string) {
  const run = await db
    .prepare("SELECT * FROM similarity_runs WHERE hackathon = ? ORDER BY created_at DESC LIMIT 1")
    .bind(hackathon)
    .first<Run>();
  if (run && (run.status === "queued" || run.status === "running") && Date.parse(run.updated_at) < Date.now() - STALE_MINUTES * 60_000) {
    return { ...run, status: "failed" as const, error: "The comparison stopped reporting." };
  }
  return run;
}

export async function createRun(db: D1Database, hackathon: string, snapshotAt: string) {
  const id = crypto.randomUUID();
  const t = now();
  await db
    .prepare("INSERT INTO similarity_runs (id, hackathon, status, snapshot_at, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?)")
    .bind(id, hackathon, snapshotAt, t, t)
    .run();
  return id;
}

export async function failRun(db: D1Database, id: string, error: string) {
  await db
    .prepare("UPDATE similarity_runs SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ?")
    .bind(error.slice(0, 200), now(), now(), id)
    .run();
}

// Starts the job on the branch this site was built from: a preview's alias is its branch.
export async function dispatch(token: string, runId: string, origin: string): Promise<string | null> {
  const host = new URL(origin).hostname;
  const alias = host.endsWith(".hackverify.pages.dev") ? host.slice(0, -".hackverify.pages.dev".length) : null;
  // Deployment ids (8 hex characters) aren't branches.
  const ref = alias && !/^[0-9a-f]{8}$/.test(alias) ? alias : "main";
  const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "HackVerify",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref, inputs: { run_id: runId, callback: origin } }),
  });
  if (res.status === 204 || res.ok) return null;
  const text = await res.text().catch(() => "");
  console.error("similarity dispatch", res.status, text.slice(0, 200));
  return `GitHub refused to start the comparison (${res.status}).`;
}

// The job signs `${t}.${runId}.${body}` with the shared secret; t is unix seconds.
export async function signatureOk(secret: string, runId: string, header: string | undefined, body: string) {
  if (!secret || !header) return false;
  const m = header.match(/^t=(\d+),v1=([0-9a-f]{64})$/);
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(Date.now() / 1000 - t) > SIGNATURE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sig = new Uint8Array(m[2].match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(`${t}.${runId}.${body}`));
}

const repoKey = (link: string | null) => {
  const r = link ? repoFromGithubLink(link) : null;
  return r ? `${r.owner}/${r.repo}` : null;
};

// What the job compares: each project's repo, its members' own repos made before the snapshot, and the repos of
// their older Devpost projects that matched (opened by the team step). D1 does the JSON work, not the Worker.
export async function workList(db: D1Database, run: Run) {
  const [projects, memberRepos, olderDevpost] = await db.batch([
    // Every project: those without a repo still get their demo links checked.
    db.prepare(`SELECT id, github_link, members, built_with, demo_links FROM projects WHERE hackathon = ? ORDER BY position`).bind(run.hackathon),
    db.prepare(
      `SELECT p.id, m.value AS member, g.login, json_extract(r.value, '$.name') AS name, json_extract(r.value, '$.created_at') AS created_at
       FROM projects p, json_each(p.members) m
       JOIN devpost_users u ON u.username = m.value
       JOIN github_users g ON g.login = u.github_login, json_each(g.repos) r
       WHERE p.hackathon = ? AND json_extract(r.value, '$.created_at') < ?`,
    ).bind(run.hackathon, run.snapshot_at),
    db.prepare(
      `SELECT f.project_id AS id, json_extract(f.details, '$.older_url') AS older_url, json_extract(f.details, '$.older_name') AS older_name,
              json_extract(f.details, '$.event') AS event, json_extract(f.details, '$.members') AS members, s.github_link
       FROM findings f JOIN projects p ON p.id = f.project_id
       JOIN devpost_software s ON s.url = json_extract(f.details, '$.older_url')
       WHERE p.hackathon = ? AND f.kind = 'older_devpost_project' AND s.github_link IS NOT NULL`,
    ).bind(run.hackathon),
  ]);

  type MemberRepo = { id: number; member: string; login: string; name: string; created_at: string };
  // Each member's newest repos, once per project.
  const perProject = new Map<number, Map<string, { key: string; source: string; members: string[]; created_at?: string; [k: string]: unknown }>>();
  const byLogin = new Map<string, MemberRepo[]>();
  for (const r of memberRepos.results as MemberRepo[]) {
    const k = `${r.id} ${r.login}`;
    byLogin.set(k, [...(byLogin.get(k) ?? []), r]);
  }
  for (const rows of byLogin.values()) {
    rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
    for (const r of rows.slice(0, REPOS_PER_MEMBER)) {
      const list = perProject.get(r.id) ?? new Map();
      const key = `${r.login}/${r.name}`;
      const entry = list.get(key.toLowerCase()) ?? { key, source: "member_repo", members: [], created_at: r.created_at };
      if (!entry.members.includes(r.member)) entry.members.push(r.member);
      list.set(key.toLowerCase(), entry);
      perProject.set(r.id, list);
    }
  }
  for (const r of olderDevpost.results as { id: number; older_url: string; older_name: string; event: string | null; members: string; github_link: string }[]) {
    const key = repoKey(r.github_link);
    if (!key) continue;
    const list = perProject.get(r.id) ?? new Map();
    list.set(key.toLowerCase(), {
      key,
      source: "older_devpost",
      older_url: r.older_url,
      older_name: r.older_name,
      event: r.event,
      members: JSON.parse(r.members || "[]"),
    });
    perProject.set(r.id, list);
  }

  return {
    start: run.snapshot_at,
    projects: (projects.results as { id: number; github_link: string | null; members: string; built_with: string | null; demo_links: string | null }[]).map((p) => {
      const key = repoKey(p.github_link);
      const older = key ? [...(perProject.get(p.id)?.values() ?? [])].filter((o) => o.key.toLowerCase() !== key.toLowerCase()) : [];
      return {
        id: p.id,
        key,
        members: JSON.parse(p.members || "[]") as string[],
        older,
        built_with: p.built_with === null ? null : (JSON.parse(p.built_with) as string[]),
        demo_links: p.demo_links === null ? null : (JSON.parse(p.demo_links) as string[]),
      };
    }),
  };
}

const STRENGTHS = ["strong", "medium", "weak", "info"];
const MAX_FINDINGS = 2000;
const MAX_DETAILS_BYTES = 6000;

// The job's findings replace the hackathon's earlier code findings. Only this hackathon's projects, known kinds
// and strengths, and bounded details are kept: the job is trusted, but its input is other people's repos.
export async function saveResults(db: D1Database, run: Run, findings: unknown, stats: unknown) {
  const rows = (Array.isArray(findings) ? findings : []).slice(0, MAX_FINDINGS).flatMap((f) => {
    if (!f || typeof f !== "object") return [];
    const { project_id, kind, strength, details } = f as Record<string, unknown>;
    if (typeof project_id !== "number" || !CODE_KINDS.includes(String(kind)) || !STRENGTHS.includes(String(strength))) return [];
    const json = JSON.stringify(details ?? {});
    if (json.length > MAX_DETAILS_BYTES) return [];
    return [{ id: project_id, kind, strength, details: json }];
  });
  await db.batch([
    db.prepare(
      `DELETE FROM findings WHERE kind IN (SELECT value FROM json_each(?2))
       AND project_id IN (SELECT id FROM projects WHERE hackathon = ?1)`,
    ).bind(run.hackathon, JSON.stringify(CODE_KINDS)),
    db.prepare(
      `INSERT INTO findings (project_id, kind, strength, details)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.kind'), json_extract(value, '$.strength'), json_extract(value, '$.details')
       FROM json_each(?2) WHERE json_extract(value, '$.id') IN (SELECT id FROM projects WHERE hackathon = ?1)`,
    ).bind(run.hackathon, JSON.stringify(rows)),
    db.prepare(
      "UPDATE similarity_runs SET status = 'done', stats = ?, updated_at = ?, finished_at = ?, done = total WHERE id = ?",
    ).bind(JSON.stringify(stats ?? {}).slice(0, 1000), now(), now(), run.id),
  ]);
  return rows.length;
}
