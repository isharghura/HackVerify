import { NO_GITHUB, now } from "./env";
import type { ProjectPage, Profile } from "./devpost";
import type { AccountRepos, OwnRepo, RepoSignals } from "./github";
import { CODE_KINDS } from "./similarity";

// Free D1 allows 50 queries per request, so every write here is one statement over a JSON list, never one per project.

export type Strength = "strong" | "medium" | "weak" | "info";

type ProjectRow = {
  id: number;
  project_link: string;
  github_link: string | null;
  title: string | null;
  tagline: string | null;
  members: string;
  github_checked_at: string | null;
  first_commit_at: string | null;
  repo_created_at: string | null;
  repo_stale: 0 | 1 | null;
  page_read_at: string | null;
  team_stale: 0 | 1 | null;
  demo_links: string | null;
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
         github_link = NULL, github_checked_at = NULL, page_read_at = NULL`,
    ).bind(hackathon, scrapedAt, JSON.stringify(links)),
    db.prepare("DELETE FROM projects WHERE hackathon = ? AND scraped_at <> ?").bind(hackathon, scrapedAt),
  ]);
}

// Projects whose Devpost page hasn't been read yet (or was read before titles and teams were saved), in gallery order.
export async function projectsNeedingPage(db: D1Database, hackathon: string, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT id, project_link FROM projects
       WHERE hackathon = ? AND (github_checked_at IS NULL OR page_read_at IS NULL) ORDER BY position LIMIT ?`,
    )
    .bind(hackathon, limit)
    .all<{ id: number; project_link: string }>();
  return results;
}

// What each page showed. github_checked_at only moves when the link changed (or was never read), since a newer
// github_checked_at makes the repo check run again.
export async function saveProjectPages(db: D1Database, found: { id: number; page: ProjectPage }[]) {
  if (found.length === 0) return;
  const rows = found.map(({ id, page }) => ({
    id,
    link: page.github === NO_GITHUB ? null : page.github,
    title: page.title,
    tagline: page.tagline,
    members: page.members,
    video: page.videoId,
    photos: page.photos,
    built_with: page.builtWith,
    demo_links: page.demoLinks,
  }));
  await db
    .prepare(
      `UPDATE projects SET
         github_checked_at = CASE WHEN github_checked_at IS NULL OR github_link IS NOT json_extract(j.value, '$.link')
                                  THEN ?1 ELSE github_checked_at END,
         github_link = json_extract(j.value, '$.link'),
         title = json_extract(j.value, '$.title'),
         tagline = json_extract(j.value, '$.tagline'),
         members = json_extract(j.value, '$.members'),
         video_id = json_extract(j.value, '$.video'),
         photos = json_extract(j.value, '$.photos'),
         built_with = json_extract(j.value, '$.built_with'),
         demo_links = json_extract(j.value, '$.demo_links'),
         page_read_at = ?1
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
              COUNT(CASE WHEN github_checked_at IS NOT NULL AND page_read_at IS NOT NULL THEN 1 END) AS pages_read,
              COUNT(github_link) AS repos,
              COUNT(CASE WHEN github_link IS NOT NULL AND NOT ${REPO_STALE} THEN 1 END) AS repos_checked
       FROM projects WHERE hackathon = ?`,
    )
    .bind(hackathon)
    .first<{ projects: number; pages_read: number; repos: number; repos_checked: number }>();
  return row ?? { projects: 0, pages_read: 0, repos: 0, repos_checked: 0 };
}

// key: what the finding is about, stable when the hackathon is checked again (see reviews in 0011).
export type Flag = { kind: string; key: string; strength: Strength; details: Record<string, unknown> };
export type ProjectReport = {
  project_link: string;
  github_link: string | null;
  title: string | null;
  tagline: string | null;
  members: string[];
  // no_github: the Devpost page has no repo link. pending: not read or checked yet.
  state: "no_github" | "pending" | "checked";
  flags: Flag[];
  history: CodeHistory | null;
  // The sponsor tech it lists under "Built with", each with where the code shows it. repo null: no repo was read.
  built_with: { checks: { tag: string; name: string; found: unknown[] }[]; repo: string | null } | null;
  eligibility: Eligibility;
};

// Basic eligibility. repo: unknown until checked. demo: each "Try it out" link and whether it loaded, null if not
// checked yet. team_limit: this check's own, null if not set.
export type Eligibility = {
  repo: "public" | "none" | "unavailable" | "unknown";
  demo: { url: string; result: "ok" | "down" | "refused"; status?: number; why?: string }[] | null;
  team_size: number;
  team_limit: number | null;
};

// A project to look at for eligibility: no repo or one nobody can open, a demo link that doesn't load, or a team
// bigger than the limit.
export const hasEligibilityIssue = (p: ProjectReport) =>
  p.eligibility.repo === "none" || p.eligibility.repo === "unavailable" ||
  !!p.eligibility.demo?.some((d) => d.result === "down") ||
  (p.eligibility.team_limit !== null && p.eligibility.team_size > p.eligibility.team_limit);

// When the project's code was written: lines of code added per hour (unix hours), and those lines split by this
// check's own dates. From commit dates, which can be changed.
export type CodeHistory = {
  commits: number;
  lines: number;
  hours: [number, number][];
  before: number;
  during: number;
  after: number;
};

// Report dates: when hacking started (this check's own) and the submission deadline.
export type ReportWindow = { start: string; deadline: string };

function codeHistory(f: FindingRow | undefined, window: ReportWindow | null): CodeHistory | null {
  if (!f) return null;
  const d = JSON.parse(f.details) as { commits?: number; lines?: number; hours?: [number, number][] };
  if (!Array.isArray(d.hours)) return null;
  const start = window ? Date.parse(window.start) / 3_600_000 : -Infinity;
  const deadline = window ? Date.parse(window.deadline) / 3_600_000 : Infinity;
  let before = 0;
  let during = 0;
  let after = 0;
  // An hour counts where it starts; the start and deadline fall on the hour at most events.
  for (const [hour, lines] of d.hours) {
    if (hour < Math.floor(start)) before += lines;
    else if (hour < deadline) during += lines;
    else after += lines;
  }
  return { commits: Number(d.commits) || 0, lines: Number(d.lines) || 0, hours: d.hours, before, during, after };
}

// The thing a finding points at, so a judge's "was this disclosed?" answer survives a re-check.
function flagKey(kind: string, d: Record<string, unknown>): string {
  const subject =
    kind === "code_match_older" ? d.repo
    : kind === "code_shared_project" ? d.other_project_link
    : kind === "older_devpost_project" ? d.older_url
    : kind === "older_github_repo" ? d.repo_link
    : kind === "forked_repo" ? d.parent
    : kind === "template_repo" ? d.template
    : kind === "large_early_commit" ? d.sha
    : null;
  return subject ? `${kind}:${String(subject).toLowerCase()}` : kind;
}

// A team member's matching repo counts as older work when made at least this many days before hacking started.
const OLDER_REPO_DAYS = 2;

const STRENGTH_ORDER: Record<Strength, number> = { strong: 0, medium: 1, weak: 2, info: 3 };

// What the report shows for one project. Findings that depend on when hacking started are worked out here,
// against this check's own start, so two people's checks of the same hackathon can differ.
function projectReport(
  p: ProjectRow,
  findings: FindingRow[],
  window: ReportWindow | null,
  starters: Map<string, number>,
  byId: Map<number, ProjectRow>,
  teamLimit: number | null,
): ProjectReport {
  const start = window?.start ?? null;
  const json = (kind: string) => {
    const f = findings.find((x) => x.kind === kind);
    return f ? JSON.parse(f.details) : null;
  };
  const members = JSON.parse(p.members || "[]") as string[];
  const eligibility: Eligibility = {
    repo: p.github_checked_at && !p.github_link ? "none"
      : findings.some((f) => f.kind === "repo_unavailable") ? "unavailable"
      : p.github_link && p.repo_stale === 0 ? "public"
      : "unknown",
    // The job reports only projects with links: none listed means nothing to check. null: the page was read
    // before links were kept, or the comparison hasn't run since.
    demo: p.demo_links === "[]" ? [] : (json("demo_check")?.links ?? null),
    team_size: members.length,
    team_limit: teamLimit,
  };
  const base = {
    project_link: p.project_link,
    github_link: p.github_link,
    title: p.title,
    tagline: p.tagline,
    members,
    history: codeHistory(findings.find((f) => f.kind === "code_history"), window),
    built_with: json("built_with"),
    eligibility,
  };
  const flag = (kind: string, strength: Strength, details: Record<string, unknown>): Flag => ({ kind, key: flagKey(kind, details), strength, details });
  // Team and code findings don't depend on the repo checks, so they show whatever state those are in.
  const teamFlags = findings.flatMap((f): Flag[] => {
    if (!ALWAYS_SHOWN.includes(f.kind) || CONTEXT_KINDS.includes(f.kind)) return [];
    const details = JSON.parse(f.details);
    if (f.kind === "code_shared_project") {
      const other = byId.get(details.other_project_id);
      return other ? [flag(f.kind, f.strength, { ...details, other_project_link: other.project_link, other_project_title: other.title })] : [];
    }
    // An older repo counts if GitHub says it was made well before this check's start. The margin is there because
    // a check's start is often when submissions opened, and teams make extra repos on the event's first night.
    if (f.kind === "older_github_repo") {
      if (!start) return [];
      const days = Math.floor((Date.parse(start) - Date.parse(details.created_at)) / 86_400_000);
      return days >= OLDER_REPO_DAYS ? [flag(f.kind, f.strength, { ...details, start, days_before: days })] : [];
    }
    return [flag(f.kind, f.strength, details)];
  });
  const sorted = (flags: Flag[]) => flags.sort((a, b) => STRENGTH_ORDER[a.strength] - STRENGTH_ORDER[b.strength]);
  if (p.github_checked_at && !p.github_link) return { ...base, state: "no_github", flags: sorted(teamFlags) };
  if (!p.github_link || p.repo_stale !== 0 || !start) return { ...base, state: "pending", flags: sorted(teamFlags) };
  const flags: Flag[] = [...teamFlags];
  // GitHub records when a repo was created itself, so unlike commit dates this can't be backdated.
  if (p.repo_created_at && p.repo_created_at < start) {
    flags.push(flag("repo_created_before_start", "medium", { repo_created_at: p.repo_created_at, start }));
  }
  if (p.first_commit_at && p.first_commit_at < start) {
    flags.push(flag("first_commit_before_start", "weak", { first_commit_at: p.first_commit_at, start }));
  }
  for (const f of findings) {
    if (f.kind === "commit_timing" || ALWAYS_SHOWN.includes(f.kind)) continue;
    const details = JSON.parse(f.details);
    // The same big first commit in several repos is a framework's starter (create-expo-app and the like), not pasted work.
    const twins = f.kind === "large_early_commit" ? (starters.get(commitSize(details)) ?? 1) - 1 : 0;
    if (twins >= STARTER_TWINS) flags.push(flag(f.kind, "info", { ...details, same_size_elsewhere: twins }));
    else flags.push(flag(f.kind, f.strength, details));
  }
  return { ...base, state: "checked", flags: sorted(flags) };
}

// A big early commit whose exact size (lines and files of code) shows up in this many other projects of the
// same hackathon is treated as a common starter.
const STARTER_TWINS = 2;
const commitSize = (d: { code_lines?: number; code_files?: number }) => `${d.code_lines}/${d.code_files}`;

// A project is flagged when anything but context (strength info) was found. A repo that can't be read counts:
// hiding it after submitting is worth a look.
export const isFlagged = (p: ProjectReport) => p.flags.some((f) => f.strength !== "info" || f.kind === "repo_unavailable");

// window: the dates this report uses (this check's start), or null if they aren't known yet.
// teamLimit: the most people a team may have, from this check, or null.
export async function loadReport(db: D1Database, hackathon: string, window: ReportWindow | null, teamLimit: number | null = null) {
  const [projects, findings] = await db.batch([
    db.prepare(
      `SELECT id, project_link, github_link, title, tagline, members, github_checked_at, first_commit_at, repo_created_at, ${REPO_STALE} AS repo_stale, page_read_at, demo_links,
              (team_checked_at IS NULL OR team_checked_at < page_read_at) AS team_stale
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
  const byId = new Map(rows.map((p) => [p.id, p]));
  const report = rows.map((p) => projectReport(p, byProject.get(p.id) ?? [], window, starters, byId, teamLimit));
  return {
    projects: report,
    flagged_count: report.filter(isFlagged).length,
    no_github_count: report.filter((p) => p.state === "no_github").length,
    eligibility_count: report.filter(hasEligibilityIssue).length,
    pages_pending: rows.filter((p) => !p.github_checked_at || !p.page_read_at).length,
    commits_pending: rows.filter((p) => p.github_link && p.repo_stale !== 0).length,
    team_pending: rows.filter((p) => p.page_read_at && p.team_stale !== 0).length,
  };
}

// ---------- Team members' older Devpost projects ----------

// A portfolio is fetched again after this long, so new projects show up.
const PROFILE_DAYS = 14;
const TEAM_STALE = "(team_checked_at IS NULL OR team_checked_at < page_read_at)";

// Team members of this hackathon whose portfolio isn't cached (or is old).
export async function membersNeedingProfiles(db: D1Database, hackathon: string, limit: number) {
  const fresh = new Date(Date.now() - PROFILE_DAYS * 24 * 3600 * 1000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT DISTINCT m.value AS username FROM projects p, json_each(p.members) m
       LEFT JOIN devpost_users u ON u.username = m.value
       WHERE p.hackathon = ? AND p.page_read_at IS NOT NULL AND (u.username IS NULL OR u.fetched_at < ?) LIMIT ?`,
    )
    .bind(hackathon, fresh, limit)
    .all<{ username: string }>();
  return results.map((r) => r.username);
}

export async function saveProfiles(db: D1Database, profiles: { username: string; profile: Profile }[]) {
  if (profiles.length === 0) return;
  const rows = profiles.map(({ username, profile }) => ({
    username,
    github: profile.github,
    github_login: githubLogin(profile.github),
    projects: JSON.stringify(profile.projects),
    missing: profile.missing ? 1 : 0,
  }));
  await db
    .prepare(
      `INSERT INTO devpost_users (username, fetched_at, github, github_login, projects, missing)
       SELECT json_extract(value, '$.username'), ?1, json_extract(value, '$.github'), json_extract(value, '$.github_login'),
              json_extract(value, '$.projects'), json_extract(value, '$.missing')
       FROM json_each(?2) WHERE true
       ON CONFLICT (username) DO UPDATE SET fetched_at = excluded.fetched_at, github = excluded.github,
         github_login = excluded.github_login, projects = excluded.projects, missing = excluded.missing`,
    )
    .bind(now(), JSON.stringify(rows))
    .run();
}

export type TeamProject = {
  id: number;
  project_link: string;
  github_link: string | null;
  title: string | null;
  tagline: string | null;
  members: string[];
  video_id: string | null;
  photos: string[] | null; // null: the page was read before screenshots were kept
};

export async function projectsNeedingTeamCheck(db: D1Database, hackathon: string, limit: number): Promise<TeamProject[]> {
  const { results } = await db
    .prepare(
      `SELECT id, project_link, github_link, title, tagline, members, video_id, photos FROM projects
       WHERE hackathon = ? AND page_read_at IS NOT NULL AND ${TEAM_STALE} ORDER BY position LIMIT ?`,
    )
    .bind(hackathon, limit)
    .all<Omit<TeamProject, "members" | "photos"> & { members: string; photos: string | null }>();
  return results.map((r) => ({
    ...r,
    members: JSON.parse(r.members || "[]") as string[],
    photos: r.photos === null ? null : (JSON.parse(r.photos) as string[]),
  }));
}

export async function loadProfiles(db: D1Database, usernames: string[]) {
  const { results } = await db
    .prepare("SELECT username, projects, missing FROM devpost_users WHERE username IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(usernames))
    .all<{ username: string; projects: string; missing: number }>();
  return new Map(results.map((r) => [r.username, r.missing ? null : (JSON.parse(r.projects) as Profile["projects"])]));
}

// photos null: opened before screenshots were kept, so it's opened again when a team is compared.
export type SoftwareFacts = {
  github_link: string | null;
  video_id: string | null;
  event: string | null;
  event_url: string | null;
  photos: string[] | null;
};

export async function loadSoftware(db: D1Database, urls: string[]) {
  const { results } = await db
    .prepare("SELECT url, github_link, video_id, event, event_url, photos FROM devpost_software WHERE url IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(urls))
    .all<{ url: string; photos: string | null } & Omit<SoftwareFacts, "photos">>();
  return new Map<string, SoftwareFacts>(
    results.map((r) => [
      r.url,
      { github_link: r.github_link, video_id: r.video_id, event: r.event, event_url: r.event_url, photos: r.photos === null ? null : (JSON.parse(r.photos) as string[]) },
    ]),
  );
}

export async function saveSoftware(db: D1Database, rows: ({ url: string } & SoftwareFacts)[]) {
  if (rows.length === 0) return;
  await db
    .prepare(
      `INSERT INTO devpost_software (url, fetched_at, github_link, video_id, event, event_url, photos)
       SELECT json_extract(value, '$.url'), ?1, json_extract(value, '$.github_link'), json_extract(value, '$.video_id'),
              json_extract(value, '$.event'), json_extract(value, '$.event_url'), json_extract(value, '$.photos')
       FROM json_each(?2) WHERE true
       ON CONFLICT (url) DO UPDATE SET fetched_at = excluded.fetched_at, github_link = excluded.github_link,
         video_id = excluded.video_id, event = excluded.event, event_url = excluded.event_url, photos = excluded.photos`,
    )
    .bind(now(), JSON.stringify(rows))
    .run();
}

// Screenshots' etags (see devpost_photos in 0012). A missing url hasn't been read yet.
export async function loadPhotoEtags(db: D1Database, urls: string[]) {
  if (urls.length === 0) return new Map<string, string>();
  const { results } = await db
    .prepare("SELECT url, etag FROM devpost_photos WHERE url IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(urls))
    .all<{ url: string; etag: string }>();
  return new Map(results.map((r) => [r.url, r.etag]));
}

export async function savePhotoEtags(db: D1Database, rows: { url: string; etag: string }[]) {
  if (rows.length === 0) return;
  await db
    .prepare(
      `INSERT INTO devpost_photos (url, etag, fetched_at)
       SELECT json_extract(value, '$.url'), json_extract(value, '$.etag'), ?1 FROM json_each(?2) WHERE true
       ON CONFLICT (url) DO UPDATE SET etag = excluded.etag, fetched_at = excluded.fetched_at`,
    )
    .bind(now(), JSON.stringify(rows))
    .run();
}

const TEAM_KINDS = ["older_devpost_project", "older_github_repo"];
// From the code job but not flags: shown in their own parts of the report.
const CONTEXT_KINDS = ["code_history", "built_with", "demo_check"];
const ALWAYS_SHOWN = [...TEAM_KINDS, ...CODE_KINDS];

export async function saveTeamFindings(
  db: D1Database,
  checked: { id: number; findings: { kind: string; strength: Strength; details: object }[] }[],
) {
  if (checked.length === 0) return;
  const ids = JSON.stringify(checked.map((c) => c.id));
  const findings = checked.flatMap(({ id, findings }) =>
    findings.map((f) => ({ id, kind: f.kind, strength: f.strength, details: JSON.stringify(f.details) })),
  );
  await db.batch([
    db.prepare(
      `DELETE FROM findings WHERE project_id IN (SELECT value FROM json_each(?1)) AND kind IN (SELECT value FROM json_each(?2))`,
    ).bind(ids, JSON.stringify(TEAM_KINDS)),
    db.prepare(
      `INSERT INTO findings (project_id, kind, strength, details)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.kind'), json_extract(value, '$.strength'), json_extract(value, '$.details')
       FROM json_each(?)`,
    ).bind(JSON.stringify(findings)),
    db.prepare("UPDATE projects SET team_checked_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(now(), ids),
  ]);
}

// How far the team step is: portfolios to fetch, then projects to compare.
export async function teamProgress(db: D1Database, hackathon: string) {
  const fresh = new Date(Date.now() - PROFILE_DAYS * 24 * 3600 * 1000).toISOString();
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(DISTINCT m.value) FROM projects p, json_each(p.members) m
          WHERE p.hackathon = ?1 AND p.page_read_at IS NOT NULL) AS members,
         (SELECT COUNT(DISTINCT m.value) FROM projects p, json_each(p.members) m
          JOIN devpost_users u ON u.username = m.value AND u.fetched_at >= ?2
          WHERE p.hackathon = ?1 AND p.page_read_at IS NOT NULL) AS members_fetched,
         (SELECT COUNT(DISTINCT u.github_login) FROM projects p, json_each(p.members) m
          JOIN devpost_users u ON u.username = m.value
          WHERE p.hackathon = ?1 AND p.page_read_at IS NOT NULL AND u.github_login IS NOT NULL) AS accounts,
         (SELECT COUNT(DISTINCT u.github_login) FROM projects p, json_each(p.members) m
          JOIN devpost_users u ON u.username = m.value
          JOIN github_users g ON g.login = u.github_login AND g.fetched_at >= ?2
          WHERE p.hackathon = ?1 AND p.page_read_at IS NOT NULL) AS accounts_fetched,
         (SELECT COUNT(*) FROM projects WHERE hackathon = ?1 AND page_read_at IS NOT NULL) AS projects,
         (SELECT COUNT(*) FROM projects WHERE hackathon = ?1 AND page_read_at IS NOT NULL AND NOT ${TEAM_STALE}) AS projects_checked`,
    )
    .bind(hackathon, fresh)
    .first<{ members: number; members_fetched: number; accounts: number; accounts_fetched: number; projects: number; projects_checked: number }>();
  return row ?? { members: 0, members_fetched: 0, accounts: 0, accounts_fetched: 0, projects: 0, projects_checked: 0 };
}

// ---------- Team members' older GitHub repos ----------

// "https://github.com/Foo/bar" -> "foo"
export function githubLogin(link: string | null): string | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return null;
    const login = url.pathname.split("/").filter(Boolean)[0];
    return login && /^[a-z0-9-]{1,39}$/i.test(login) ? login.toLowerCase() : null;
  } catch {
    return null;
  }
}

// GitHub accounts of this hackathon's team members whose repos aren't cached (or are old).
export async function accountsNeedingRepos(db: D1Database, hackathon: string, limit: number) {
  const fresh = new Date(Date.now() - PROFILE_DAYS * 24 * 3600 * 1000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT DISTINCT u.github_login AS login FROM projects p, json_each(p.members) m
       JOIN devpost_users u ON u.username = m.value
       LEFT JOIN github_users g ON g.login = u.github_login
       WHERE p.hackathon = ? AND p.page_read_at IS NOT NULL AND u.github_login IS NOT NULL
         AND (g.login IS NULL OR g.fetched_at < ?) LIMIT ?`,
    )
    .bind(hackathon, fresh, limit)
    .all<{ login: string }>();
  return results.map((r) => r.login);
}

export async function saveAccountRepos(db: D1Database, rows: { login: string; repos: AccountRepos }[]) {
  const known = rows.filter((r) => r.repos !== null);
  if (known.length === 0) return;
  const json = known.map(({ login, repos }) => ({
    login,
    repos: JSON.stringify(repos === "missing" ? [] : repos),
    missing: repos === "missing" ? 1 : 0,
  }));
  await db
    .prepare(
      `INSERT INTO github_users (login, fetched_at, repos, missing)
       SELECT json_extract(value, '$.login'), ?1, json_extract(value, '$.repos'), json_extract(value, '$.missing')
       FROM json_each(?2) WHERE true
       ON CONFLICT (login) DO UPDATE SET fetched_at = excluded.fetched_at, repos = excluded.repos, missing = excluded.missing`,
    )
    .bind(now(), JSON.stringify(json))
    .run();
}

// Each Devpost member's GitHub login and own repos, for those who link an account GitHub knows.
export async function loadMemberRepos(db: D1Database, usernames: string[]) {
  const { results } = await db
    .prepare(
      `SELECT u.username, g.login, g.repos FROM devpost_users u JOIN github_users g ON g.login = u.github_login
       WHERE g.missing = 0 AND u.username IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(usernames))
    .all<{ username: string; login: string; repos: string }>();
  return new Map(results.map((r) => [r.username, { login: r.login, repos: JSON.parse(r.repos) as OwnRepo[] }]));
}
