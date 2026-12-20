import { NO_GITHUB, now } from "./env";
import type { RepoHistory } from "./scrape";

// Free D1 allows 50 queries per request, so every write here is one statement over a JSON list, never one per project.

export type Strength = "strong" | "medium" | "weak" | "info";

type ProjectRow = {
  id: number;
  project_link: string;
  github_link: string | null;
  github_checked_at: string | null;
  first_commit_at: string | null;
  history_stale: 0 | 1;
};
type FindingRow = { project_id: number; kind: string; strength: Strength; details: string };

// Findings the repo history check owns. Re-running it replaces only these.
// commit_timing is the old per-hackathon "early / judging" result, replaced by first_commit_at + judging_commits.
const HISTORY_KINDS = ["judging_commits", "repo_unavailable", "commit_timing"];

// A repo's history needs (re)checking: never checked, or its GitHub link was read again since.
const HISTORY_STALE = "(history_checked_at IS NULL OR history_checked_at < github_checked_at)";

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

// Projects with a GitHub link whose history hasn't been checked yet, in gallery order.
export async function projectsNeedingHistory(db: D1Database, hackathon: string, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT id, github_link FROM projects
       WHERE hackathon = ? AND github_link IS NOT NULL AND ${HISTORY_STALE} ORDER BY position LIMIT ?`,
    )
    .bind(hackathon, limit)
    .all<{ id: number; github_link: string }>();
  return results;
}

export async function saveHistory(
  db: D1Database,
  checked: { id: number; history: RepoHistory }[],
  window: { deadline: string; judgingEnd: string },
) {
  if (checked.length === 0) return;
  const ids = JSON.stringify(checked.map((c) => c.id));
  const findings = checked.flatMap(({ id, history }) => {
    if (history === "unavailable") return [{ id, kind: "repo_unavailable", strength: "info", details: {} }];
    if (!history.judgingCommits) return [];
    // Weak on purpose: commit dates are easy to fake, and honest teams keep pushing fixes.
    return [{ id, kind: "judging_commits", strength: "weak", details: window }];
  });
  const firstCommits = checked.map(({ id, history }) => ({ id, at: history === "unavailable" ? null : history.firstCommitAt }));
  await db.batch([
    db.prepare(
      `DELETE FROM findings WHERE project_id IN (SELECT value FROM json_each(?1))
       AND kind IN (SELECT value FROM json_each(?2))`,
    ).bind(ids, JSON.stringify(HISTORY_KINDS)),
    db.prepare(
      `INSERT INTO findings (project_id, kind, strength, details)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.kind'), json_extract(value, '$.strength'), json_extract(value, '$.details')
       FROM json_each(?)`,
    ).bind(JSON.stringify(findings.map((f) => ({ ...f, details: JSON.stringify(f.details) })))),
    db.prepare(
      `UPDATE projects SET first_commit_at = json_extract(j.value, '$.at'), history_checked_at = ?1
       FROM json_each(?2) AS j WHERE projects.id = json_extract(j.value, '$.id')`,
    ).bind(now(), JSON.stringify(firstCommits)),
  ]);
}

export async function progress(db: D1Database, hackathon: string) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS projects,
              COUNT(github_checked_at) AS pages_read,
              COUNT(github_link) AS repos,
              COUNT(CASE WHEN github_link IS NOT NULL AND NOT ${HISTORY_STALE} THEN 1 END) AS repos_checked
       FROM projects WHERE hackathon = ?`,
    )
    .bind(hackathon)
    .first<{ projects: number; pages_read: number; repos: number; repos_checked: number }>();
  return row ?? { projects: 0, pages_read: 0, repos: 0, repos_checked: 0 };
}

export type Status = true | "NA" | "early" | "judging" | "both" | "unavailable" | null;

// The report's format: true = clean, "NA" = no GitHub link,
// "early" / "judging" / "both" / "unavailable" = flagged, null = not checked yet.
// early compares the repo's first commit with this person's hacking start, so two people's checks of
// the same hackathon can differ.
function status(p: ProjectRow, findings: FindingRow[], start: string): Status {
  if (p.github_checked_at && !p.github_link) return "NA";
  if (!p.github_link || p.history_stale) return null;
  if (findings.some((f) => f.kind === "repo_unavailable")) return "unavailable";
  const early = p.first_commit_at !== null && p.first_commit_at < start;
  const judging = findings.some((f) => f.kind === "judging_commits");
  return early && judging ? "both" : early ? "early" : judging ? "judging" : true;
}

// start: the hacking start this report uses (ISO), or null if the dates aren't known yet.
export async function loadReport(db: D1Database, hackathon: string, start: string | null) {
  const [projects, findings] = await db.batch([
    db.prepare(
      `SELECT id, project_link, github_link, github_checked_at, first_commit_at, ${HISTORY_STALE} AS history_stale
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
  return {
    project_links: rows.map((p) => p.project_link),
    github_links: rows.map((p) => (p.github_checked_at ? (p.github_link ?? NO_GITHUB) : null)),
    first_commits: rows.map((p) => p.first_commit_at),
    commit_validity_status: rows.map((p) => (start ? status(p, byProject.get(p.id) ?? [], start) : null)),
    pages_pending: rows.filter((p) => !p.github_checked_at).length,
    commits_pending: rows.filter((p) => p.github_link && p.history_stale).length,
  };
}
