import type { PortfolioProject } from "./devpost";
import type { SoftwareFacts, Strength, TeamProject } from "./projects";
import { repoFromGithubLink } from "./links";
import type { OwnRepo } from "./github";
import { sameName, sameRepoName, similarDescription, similarTagline } from "./similar";

// At most this many older projects per project are opened and reported, closest matches first.
const MAX_MATCHES = 3;

export type OlderMatch = { url: string; strength: Strength; details: Record<string, unknown> };

const sameRepo = (a: string | null, b: string | null) => {
  const ra = a ? repoFromGithubLink(a) : null;
  const rb = b ? repoFromGithubLink(b) : null;
  return !!ra && !!rb && ra.owner.toLowerCase() === rb.owner.toLowerCase() && ra.repo.toLowerCase() === rb.repo.toLowerCase();
};

// The first of this project's screenshots that is the same file as one of the older project's (same etag).
function sameScreenshot(mine: string[] | null, theirs: string[] | null, etags: Map<string, string>) {
  for (const a of mine ?? []) {
    const etag = etags.get(a);
    if (!etag) continue;
    const b = (theirs ?? []).find((u) => etags.get(u) === etag);
    if (b) return { photo: a, older_photo: b };
  }
  return null;
}

// Every screenshot a comparison needs: the project's and those of its matched older projects that were opened.
export function photosToCompare(p: TeamProject, olderUrls: string[], known: Map<string, SoftwareFacts>): string[] {
  if (!p.photos?.length) return [];
  const theirs = olderUrls.flatMap((u) => known.get(u)?.photos ?? []);
  return theirs.length ? [...p.photos, ...theirs] : [];
}

// A team member's projects made before this one (Devpost software ids only go up) whose name or tagline matches.
// With the older project's page known (`known`), a shared GitHub repo, demo video or screenshot file makes it strong.
// Projects a member's portfolio doesn't list (not accepted onto the team) can't be dated, so they're skipped.
export function olderProjectFindings(
  p: TeamProject,
  profiles: Map<string, PortfolioProject[] | null>,
  known: Map<string, SoftwareFacts>,
  etags: Map<string, string> = new Map(),
): OlderMatch[] {
  const matches = new Map<string, { older: PortfolioProject; members: string[]; name: boolean; tagline: boolean }>();
  for (const member of p.members) {
    const portfolio = profiles.get(member);
    if (!portfolio) continue;
    const current = portfolio.find((x) => x.url === p.project_link);
    if (!current) continue;
    for (const older of portfolio) {
      if (older.id >= current.id || older.url === p.project_link) continue;
      const name = sameName(p.title, older.name);
      const tagline = similarTagline(p.tagline, older.tagline);
      if (!name && !tagline) continue;
      const m = matches.get(older.url) ?? { older, members: [], name, tagline };
      m.members.push(member);
      matches.set(older.url, m);
    }
  }
  return [...matches.values()]
    .sort((a, b) => Number(b.name) + Number(b.tagline) - (Number(a.name) + Number(a.tagline)) || b.older.id - a.older.id)
    .slice(0, MAX_MATCHES)
    .map(({ older, members, name, tagline }) => {
      const facts = known.get(older.url);
      const repo = !!facts && sameRepo(p.github_link, facts.github_link);
      const video = !!facts && !!p.video_id && p.video_id === facts.video_id;
      const screenshot = facts ? sameScreenshot(p.photos, facts.photos, etags) : null;
      return {
        url: older.url,
        // The same repo, demo video or screenshot file as an older project is hard to explain as new work.
        // A matching name or tagline alone may be a disclosed continuation, or a coincidence.
        strength: repo || video || screenshot ? "strong" : "medium",
        details: {
          older_url: older.url,
          older_name: older.name,
          older_tagline: older.tagline,
          event: older.event ?? facts?.event ?? null,
          event_url: older.event_url ?? facts?.event_url ?? null,
          members,
          same_name: name,
          similar_tagline: tagline,
          same_repo: repo,
          same_video: video,
          same_screenshot: !!screenshot,
          screenshot,
          github_link: repo ? facts!.github_link : null,
        },
      };
    });
}

// Repos a team member made themselves (not forks) with the project's name or a description like its tagline.
// Whether one was made before the hackathon is decided per check (see projectReport), against that check's start.
// The project's own repo is left out: its creation date is already its own finding.
export function olderRepoFindings(
  p: TeamProject,
  memberRepos: Map<string, { login: string; repos: OwnRepo[] }>,
): { kind: string; strength: Strength; details: Record<string, unknown> }[] {
  const own = p.github_link ? repoFromGithubLink(p.github_link) : null;
  const seen = new Map<string, { login: string; repo: OwnRepo; members: string[]; name: boolean; description: boolean }>();
  for (const member of p.members) {
    const account = memberRepos.get(member);
    if (!account) continue;
    for (const repo of account.repos) {
      if (own && own.owner.toLowerCase() === account.login && own.repo.toLowerCase() === repo.name.toLowerCase()) continue;
      const name = sameRepoName(p.title, repo.name);
      const description = similarDescription(p.tagline, repo.description);
      if (!name && !description) continue;
      const key = `${account.login}/${repo.name}`.toLowerCase();
      const m = seen.get(key) ?? { login: account.login, repo, members: [], name, description };
      if (!m.members.includes(member)) m.members.push(member);
      seen.set(key, m);
    }
  }
  return [...seen.values()]
    .sort((a, b) => a.repo.created_at.localeCompare(b.repo.created_at))
    .slice(0, MAX_REPO_MATCHES)
    .map(({ login, repo, members, name, description }) => ({
      kind: "older_github_repo",
      // A name match alone can be a coincidence or a planned idea; with the description too it's likely the same work.
      strength: name && description ? "strong" : "medium",
      details: {
        repo_link: `https://github.com/${login}/${encodeURIComponent(repo.name)}`,
        repo_name: repo.name,
        description: repo.description,
        created_at: repo.created_at,
        members,
        same_name: name,
        similar_description: description,
      },
    }));
}

// Older repos kept per project, oldest first (those made after the hackathon are dropped per check anyway).
const MAX_REPO_MATCHES = 3;
