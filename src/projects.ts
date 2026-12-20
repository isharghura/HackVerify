import { NO_GITHUB, now } from "./env";
import type { CommitVerdict } from "./scrape";

// Free D1 allows 50 queries per request, so every write here is one statement over a JSON list, never one per project.

export type Strength = "strong" | "medium" | "weak" | "info";

type ProjectRow = {
  id: number;
  project_link: string;
  github_link: string | null;
  github_checked_at: string | null;
  commits_checked_at: string | null;
};
type FindingRow = { project_id: number; kind: string; strength: Strength; details: string };

// Findings the commit timing check owns. Re-running the check replaces only these.
const COMMIT_KINDS = ["commit_timing", "repo_unavailable"];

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

// Projects with a GitHub link whose commits haven't been checked yet, in gallery order.
export async function projectsNeedingCommitCheck(db: D1Database, hackathon: string, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT id, github_link FROM projects
       WHERE hackathon = ? AND github_link IS NOT NULL AND commits_checked_at IS NULL ORDER BY position LIMIT ?`,
    )
    .bind(hackathon, limit)
    .all<{ id: number; github_link: string }>();
  return results;
}

export async function saveCommitChecks(
  db: D1Database,
  checked: { id: number; verdict: CommitVerdict }[],
  window: { start: string; deadline: string; judgingEnd: string },
) {
  if (checked.length === 0) return;
  const ids = JSON.stringify(checked.map((c) => c.id));
  const findings = checked.flatMap(({ id, verdict }) => {
    if (verdict === true) return [];
    if (verdict === "unavailable") return [{ id, kind: "repo_unavailable", strength: "info", details: {} }];
    // Weak on purpose: commit dates are easy to fake, and honest teams start early or keep pushing.
    return [{
      id,
      kind: "commit_timing",
      strength: "weak",
      details: { early: verdict !== "judging", judging: verdict !== "early", ...window },
    }];
  });
  await db.batch([
    db.prepare(
      `DELETE FROM findings WHERE project_id IN (SELECT value FROM json_each(?1))
       AND kind IN (SELECT value FROM json_each(?2))`,
    ).bind(ids, JSON.stringify(COMMIT_KINDS)),
    db.prepare(
      `INSERT INTO findings (project_id, kind, strength, details)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.kind'), json_extract(value, '$.strength'), json_extract(value, '$.details')
       FROM json_each(?)`,
    ).bind(JSON.stringify(findings.map((f) => ({ ...f, details: JSON.stringify(f.details) })))),
    db.prepare("UPDATE projects SET commits_checked_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(now(), ids),
  ]);
}

// The hacking start changed, so every commit check has to run again.
export async function resetCommitChecks(db: D1Database, hackathon: string) {
  await db.batch([
    db.prepare(
      `DELETE FROM findings WHERE project_id IN (SELECT id FROM projects WHERE hackathon = ?1)
       AND kind IN (SELECT value FROM json_each(?2))`,
    ).bind(hackathon, JSON.stringify(COMMIT_KINDS)),
    db.prepare("UPDATE projects SET commits_checked_at = NULL WHERE hackathon = ?").bind(hackathon),
  ]);
}

export async function progress(db: D1Database, hackathon: string) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS projects,
              COUNT(github_checked_at) AS pages_read,
              COUNT(github_link) AS repos,
              COUNT(CASE WHEN github_link IS NOT NULL THEN commits_checked_at END) AS repos_checked
       FROM projects WHERE hackathon = ?`,
    )
    .bind(hackathon)
    .first<{ projects: number; pages_read: number; repos: number; repos_checked: number }>();
  return row ?? { projects: 0, pages_read: 0, repos: 0, repos_checked: 0 };
}

// Commit check result in the dashboard's format: true = clean, "NA" = no GitHub link,
// "early" / "judging" / "both" / "unavailable" = flagged, null = not checked yet.
function commitStatus(p: ProjectRow, findings: FindingRow[]): CommitVerdict | "NA" | null {
  if (p.github_checked_at && !p.github_link) return "NA";
  if (!p.commits_checked_at) return null;
  if (findings.some((f) => f.kind === "repo_unavailable")) return "unavailable";
  const timing = findings.find((f) => f.kind === "commit_timing");
  if (!timing) return true;
  const { early, judging } = JSON.parse(timing.details) as { early?: boolean; judging?: boolean };
  return early && judging ? "both" : early ? "early" : "judging";
}

export async function loadReport(db: D1Database, hackathon: string) {
  const [projects, findings] = await db.batch([
    db.prepare(
      `SELECT id, project_link, github_link, github_checked_at, commits_checked_at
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
    commit_validity_status: rows.map((p) => commitStatus(p, byProject.get(p.id) ?? [])),
    commits_pending: rows.filter((p) => p.github_link && !p.commits_checked_at).length,
  };
}
