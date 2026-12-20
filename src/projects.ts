import { NO_GITHUB, now } from "./env";
import type { RepoSignals } from "./github";

// Free D1 allows 50 queries per request, so every write here is one statement over a JSON list, never one per project.

export type Strength = "strong" | "medium" | "weak" | "info";

type ProjectRow = {
  id: number;
  project_link: string;
  github_link: string | null;
  github_checked_at: string | null;
  first_commit_at: string | null;
  repo_created_at: string | null;
  repo_stale: 0 | 1 | null;
};
type FindingRow = { project_id: number; kind: string; strength: Strength; details: string };

// Findings the repo check owns. Re-running it replaces only these.
// commit_timing is the oldest format ("early / judging" per hackathon), from before per-check start times.
const REPO_KINDS = ["judging_commits", "repo_unavailable", "forked_repo", "template_repo", "large_early_commit", "commit_timing"];

// A repo needs (re)checking: never checked, or its GitHub link was read again since.
const REPO_STALE = "(repo_checked_at IS NULL OR repo_checked_at < github_checked_at)";

// The gallery as it is now. Every project's checks start over (the team may have changed its page or repo),
// and projects that left the gallery are removed.
export async function saveGallery(db: D1Database, hackathon: string, links: string[]) {
  const scrapedAt = now();
  await db.batch([
    db.prepare("DELETE FROM findings WHERE project_id IN (SELECT id FROM projects WHERE hackathon = ?)").bind(hackathon),
    db.prepare(
      `INSERT INTO projects (hackathon, position, project_link, scraped_at)
       SELECT ?1, key, value, ?2 FROM json_each(?3) WHERE true
       ON CONFLICT (hackathon, project_link) DO UPDATE SET
         position = excluded.position, scraped_at = excluded.scraped_at,
         github_link = NULL, github_checked_at = NULL, commits_checked_at = NULL`,
    ).bind(hackathon, scrapedAt, JSON.stringify(links)),
    db.prepare("DELETE FROM projects WHERE hackathon = ? AND scraped_at <> ?").bind(hackathon, scrapedAt),
  ]);
}

// Projects whose Devpost page hasn't been read yet, in gallery order.
export async function projectsNeedingGithub(db: D1Database, hackathon: string, limit: number) {
  const { results } = await db
    .prepare("SELECT id, project_link FROM projects WHERE hackathon = ? AND github_checked_at IS NULL ORDER BY position LIMIT ?")
    .bind(hackathon, limit)
    .all<{ id: number; project_link: string }>();
  return results;
}

// link: the GitHub link found, or NO_GITHUB if the page has none.
export async function saveGithubLinks(db: D1Database, found: { id: number; link: string }[]) {
  if (found.length === 0) return;
  const rows = found.map(({ id, link }) => ({ id, link: link === NO_GITHUB ? null : link }));
  await db
    .prepare(
      `UPDATE projects SET github_link = json_extract(j.value, '$.link'), github_checked_at = ?1, commits_checked_at = NULL
       FROM json_each(?2) AS j WHERE projects.id = json_extract(j.value, '$.id')`,
    )
    .bind(now(), JSON.stringify(rows))
    .run();
}

// Projects with a GitHub link whose repo hasn't been checked yet, in gallery order.
export async function projectsNeedingRepoCheck(db: D1Database, hackathon: string, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT id, github_link FROM projects
       WHERE hackathon = ? AND github_link IS NOT NULL AND ${REPO_STALE} ORDER BY position LIMIT ?`,
    )
    .bind(hackathon, limit)
    .all<{ id: number; github_link: string }>();
  return results;
}

// signals: null ones (GitHub didn't answer) are left unchecked so the next batch tries again.
export async function saveRepoSignals(
  db: D1Database,
  checked: { id: number; signals: RepoSignals }[],
  window: { deadline: string; judgingEnd: string },
) {
  const done = checked.filter((c) => c.signals !== null);
  if (done.length === 0) return;
  const ids = JSON.stringify(done.map((c) => c.id));
  const findings = done.flatMap(({ id, signals }) => {
    if (signals === "unavailable") return [{ id, kind: "repo_unavailable", strength: "info", details: {} }];
    const s = signals!;
    const out: { id: number; kind: string; strength: Strength; details: object }[] = [];
    // Weak on purpose: commit dates are easy to fake, and honest teams keep pushing fixes.
    if (s.judgingCommits) out.push({ id, kind: "judging_commits", strength: "weak", details: window });
    // A fork carries its parent's code and history; the parent may be the team's own older project.
    if (s.fork) out.push({ id, kind: "forked_repo", strength: "medium", details: { parent: s.fork.parent, parent_created_at: s.fork.parentCreatedAt } });
    // Context, not a flag: a template's files arrive in the first commit.
    if (s.template) out.push({ id, kind: "template_repo", strength: "info", details: { template: s.template } });
    if (s.largeCommit) out.push({ id, kind: "large_early_commit", strength: "medium", details: s.largeCommit });
    return out;
  });
  const facts = done.map(({ id, signals }) =>
    signals === "unavailable" ? { id, first: null, created: null } : { id, first: signals!.firstCommitAt, created: signals!.createdAt },
  );
  await db.batch([
    db.prepare(
      `DELETE FROM findings WHERE project_id IN (SELECT value FROM json_each(?1))
       AND kind IN (SELECT value FROM json_each(?2))`,
    ).bind(ids, JSON.stringify(REPO_KINDS)),
    db.prepare(
      `INSERT INTO findings (project_id, kind, strength, details)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.kind'), json_extract(value, '$.strength'), json_extract(value, '$.details')
       FROM json_each(?)`,
    ).bind(JSON.stringify(findings.map((f) => ({ ...f, details: JSON.stringify(f.details) })))),
    db.prepare(
      `UPDATE projects SET first_commit_at = json_extract(j.value, '$.first'), repo_created_at = json_extract(j.value, '$.created'),
       repo_checked_at = ?1
       FROM json_each(?2) AS j WHERE projects.id = json_extract(j.value, '$.id')`,
    ).bind(now(), JSON.stringify(facts)),
  ]);
}

export async function progress(db: D1Database, hackathon: string) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS projects,
              COUNT(github_checked_at) AS pages_read,
              COUNT(github_link) AS repos,
              COUNT(CASE WHEN github_link IS NOT NULL AND NOT ${REPO_STALE} THEN 1 END) AS repos_checked
       FROM projects WHERE hackathon = ?`,
    )
    .bind(hackathon)
    .first<{ projects: number; pages_read: number; repos: number; repos_checked: number }>();
  return row ?? { projects: 0, pages_read: 0, repos: 0, repos_checked: 0 };
}

export type Flag = { kind: string; strength: Strength; details: Record<string, unknown> };
export type ProjectReport = {
  project_link: string;
  github_link: string | null;
  // no_github: the Devpost page has no repo link. pending: not read or checked yet.
  state: "no_github" | "pending" | "checked";
  flags: Flag[];
};

const STRENGTH_ORDER: Record<Strength, number> = { strong: 0, medium: 1, weak: 2, info: 3 };

// What the report shows for one project. Findings that depend on when hacking started are worked out here,
// against this check's own start, so two people's checks of the same hackathon can differ.
function projectReport(p: ProjectRow, findings: FindingRow[], start: string | null, starters: Map<string, number>): ProjectReport {
  const base = { project_link: p.project_link, github_link: p.github_link };
  if (p.github_checked_at && !p.github_link) return { ...base, state: "no_github", flags: [] };
  if (!p.github_link || p.repo_stale !== 0 || !start) return { ...base, state: "pending", flags: [] };
  const flags: Flag[] = [];
  // GitHub records when a repo was created itself, so unlike commit dates this can't be backdated.
  if (p.repo_created_at && p.repo_created_at < start) {
    flags.push({ kind: "repo_created_before_start", strength: "medium", details: { repo_created_at: p.repo_created_at, start } });
  }
  if (p.first_commit_at && p.first_commit_at < start) {
    flags.push({ kind: "first_commit_before_start", strength: "weak", details: { first_commit_at: p.first_commit_at, start } });
  }
  for (const f of findings) {
    if (f.kind === "commit_timing") continue;
    const details = JSON.parse(f.details);
    // The same big first commit in several repos is a framework's starter (create-expo-app and the like), not pasted work.
    const twins = f.kind === "large_early_commit" ? (starters.get(commitSize(details)) ?? 1) - 1 : 0;
    if (twins >= STARTER_TWINS) flags.push({ kind: f.kind, strength: "info", details: { ...details, same_size_elsewhere: twins } });
    else flags.push({ kind: f.kind, strength: f.strength, details });
  }
  flags.sort((a, b) => STRENGTH_ORDER[a.strength] - STRENGTH_ORDER[b.strength]);
  return { ...base, state: "checked", flags };
}

// A big early commit whose exact size (lines and files of code) shows up in this many other projects of the
// same hackathon is treated as a common starter.
const STARTER_TWINS = 2;
const commitSize = (d: { code_lines?: number; code_files?: number }) => `${d.code_lines}/${d.code_files}`;

// A project is flagged when anything but context (strength info) was found. A repo that can't be read counts:
// hiding it after submitting is worth a look.
export const isFlagged = (p: ProjectReport) => p.flags.some((f) => f.strength !== "info" || f.kind === "repo_unavailable");

// start: the hacking start this report uses (ISO), or null if the dates aren't known yet.
export async function loadReport(db: D1Database, hackathon: string, start: string | null) {
  const [projects, findings] = await db.batch([
    db.prepare(
      `SELECT id, project_link, github_link, github_checked_at, first_commit_at, repo_created_at, ${REPO_STALE} AS repo_stale
       FROM projects WHERE hackathon = ? ORDER BY position`,
    ).bind(hackathon),
    db.prepare(
      `SELECT f.project_id, f.kind, f.strength, f.details FROM findings f
       JOIN projects p ON p.id = f.project_id WHERE p.hackathon = ? ORDER BY f.id`,
    ).bind(hackathon),
  ]);
  const rows = projects.results as ProjectRow[];
  const byProject = new Map<number, FindingRow[]>();
  for (const f of findings.results as FindingRow[]) {
    byProject.set(f.project_id, [...(byProject.get(f.project_id) ?? []), f]);
  }
  const starters = new Map<string, number>();
  for (const f of findings.results as FindingRow[]) {
    if (f.kind !== "large_early_commit") continue;
    const size = commitSize(JSON.parse(f.details));
    starters.set(size, (starters.get(size) ?? 0) + 1);
  }
  const report = rows.map((p) => projectReport(p, byProject.get(p.id) ?? [], start, starters));
  return {
    projects: report,
    flagged_count: report.filter(isFlagged).length,
    no_github_count: report.filter((p) => p.state === "no_github").length,
    pages_pending: rows.filter((p) => !p.github_checked_at).length,
    commits_pending: rows.filter((p) => p.github_link && p.repo_stale !== 0).length,
  };
}
