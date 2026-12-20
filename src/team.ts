import type { PortfolioProject } from "./devpost";
import type { SoftwareFacts, Strength, TeamProject } from "./projects";
import { repoFromGithubLink } from "./links";
import { sameName, similarTagline } from "./similar";

// At most this many older projects per project are opened and reported, closest matches first.
const MAX_MATCHES = 3;

export type OlderMatch = { url: string; strength: Strength; details: Record<string, unknown> };

const sameRepo = (a: string | null, b: string | null) => {
  const ra = a ? repoFromGithubLink(a) : null;
  const rb = b ? repoFromGithubLink(b) : null;
  return !!ra && !!rb && ra.owner.toLowerCase() === rb.owner.toLowerCase() && ra.repo.toLowerCase() === rb.repo.toLowerCase();
};

// A team member's projects made before this one (Devpost software ids only go up) whose name or tagline matches.
// With the older project's page known (`known`), a shared GitHub repo or demo video makes it strong.
// Projects a member's portfolio doesn't list (not accepted onto the team) can't be dated, so they're skipped.
export function olderProjectFindings(
  p: TeamProject,
  profiles: Map<string, PortfolioProject[] | null>,
  known: Map<string, SoftwareFacts>,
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
      return {
        url: older.url,
        // The same repo or demo video as an older project is hard to explain as new work. A matching
        // name or tagline alone may be a disclosed continuation, or a coincidence.
        strength: repo || video ? "strong" : "medium",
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
          github_link: repo ? facts!.github_link : null,
        },
      };
    });
}
