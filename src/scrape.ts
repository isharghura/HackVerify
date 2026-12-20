import { cleanGithubLink, cleanProjectLink, repoFromGithubLink } from "./links";

export const HEADERS = { "User-Agent": "HackVerify (+https://hackverify.pages.dev)" };

async function rewrite(res: Response, rewriter: HTMLRewriter) {
  await rewriter.transform(res).arrayBuffer();
}

// Run fn over items with at most `limit` in flight (Workers allow 6 open connections).
export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Rows of the table on <hackathon>/details/dates, e.g. "Submissions" and "Judging", each with ISO start/end dates.
export async function scrapeDates(devpostLink: string): Promise<{ submissions: string[]; judging: string[] }> {
  const res = await fetch(`${devpostLink}/details/dates`, { headers: HEADERS });
  if (!res.ok) return { submissions: [], judging: [] };

  const rows: { label: string; dates: string[] }[] = [];
  let row: { label: string; dates: string[] } | null = null;
  let text = "";

  await rewrite(
    res,
    new HTMLRewriter()
      .on("tr", {
        element() {
          row = { label: "", dates: [] };
          rows.push(row);
        },
      })
      .on("td", {
        element(el) {
          text = "";
          const iso = el.getAttribute("data-iso-date");
          if (iso && row) row.dates.push(iso);
        },
        text(chunk) {
          text += chunk.text;
          if (chunk.lastInTextNode) {
            if (row && !row.label && text.trim()) row.label = text.trim();
            text = "";
          }
        },
      }),
  );

  const datesFor = (label: string) => rows.find((r) => r.label.toLowerCase() === label && r.dates.length > 0)?.dates ?? [];
  return { submissions: datesFor("submissions"), judging: datesFor("judging") };
}

// One gallery page of project links. Empty means we ran past the last page.
async function scrapeGalleryPage(devpostLink: string, page: number): Promise<string[] | null> {
  const res = await fetch(`${devpostLink}/project-gallery?page=${page}`, { headers: HEADERS });
  if (!res.ok) {
    console.error("devpost gallery refused", devpostLink, page, res.status);
    await res.body?.cancel();
    return null;
  }
  const links: string[] = [];
  await rewrite(
    res,
    new HTMLRewriter().on('a.block-wrapper-link[href*="/software/"]', {
      element(el) {
        const link = cleanProjectLink(el.getAttribute("href") ?? "", devpostLink);
        if (link) links.push(link);
      },
    }),
  );
  return links;
}

export async function scrapeProjects(devpostLink: string, maxPages: number) {
  const projects: string[] = [];
  let truncated = true;
  for (let page = 1; page <= maxPages; page++) {
    const links = await scrapeGalleryPage(devpostLink, page);
    if (!links || links.length === 0) {
      truncated = false;
      break;
    }
    projects.push(...links);
  }
  return { projects: [...new Set(projects)], truncated };
}

// First github.com link on a Devpost project page.
// null means the page could not be loaded (rate limited, bot check, outage), so try again later.
// A deleted project (404) really has no link.
export async function githubLinkFor(projectLink: string): Promise<string | null> {
  try {
    const res = await fetch(projectLink, { headers: HEADERS });
    if (res.status === 404 || res.status === 410) return cleanGithubLink(null);
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    let found: string | null = null;
    await rewrite(
      res,
      new HTMLRewriter().on('a[href*="github.com"]', {
        element(el) {
          found ??= el.getAttribute("href");
        },
      }),
    );
    return cleanGithubLink(found);
  } catch {
    return null;
  }
}

type Commit = { commit?: { author?: { date?: string }; committer?: { date?: string } } };

const githubHeaders = (token: string) => ({ ...HEADERS, Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` });

// One page of a repo's commits, newest first. "empty" for a repo with no commits, null if it can't be read.
async function commitsPage(owner: string, repo: string, token: string, params: Record<string, string>) {
  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?${new URLSearchParams({ per_page: "1", ...params })}`,
    { headers: githubHeaders(token) },
  );
  if (res.status === 409) return "empty" as const;
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const commits = (await res.json()) as Commit[];
  // With per_page=1 the "last" page number is the commit count, and that page holds the oldest commit.
  const last = res.headers.get("Link")?.match(/[?&]page=(\d+)>; rel="last"/);
  return { commits: Array.isArray(commits) ? commits : [], lastPage: last ? Number(last[1]) : 1 };
}

// The earlier of a commit's author and committer dates: a rebase keeps the author date of old work.
function commitDate(c: Commit | undefined): string | null {
  const dates = [c?.commit?.author?.date, c?.commit?.committer?.date]
    .map((d) => (d ? Date.parse(d) : NaN))
    .filter((d) => !Number.isNaN(d));
  return dates.length ? new Date(Math.min(...dates)).toISOString() : null;
}

// firstCommitAt: when the repo's oldest commit was made (null for an empty repo), so any hacking start can be compared later.
// judgingCommits: anything committed between the deadline and the end of judging? Commits after judging are fine.
export type RepoHistory = { firstCommitAt: string | null; judgingCommits: boolean } | "unavailable";

export async function repoHistory(
  githubLink: string,
  token: string,
  window: { deadline: string; judgingEnd: string },
): Promise<RepoHistory> {
  const repo = repoFromGithubLink(githubLink);
  if (!repo) return "unavailable";
  try {
    const [newest, judging] = await Promise.all([
      commitsPage(repo.owner, repo.repo, token, {}),
      commitsPage(repo.owner, repo.repo, token, { since: window.deadline, until: window.judgingEnd }),
    ]);
    if (newest === null || judging === null) return "unavailable";
    if (newest === "empty") return { firstCommitAt: null, judgingCommits: false };
    const judgingCommits = judging !== "empty" && judging.commits.length > 0;
    if (newest.lastPage <= 1) return { firstCommitAt: commitDate(newest.commits[0]), judgingCommits };
    const oldest = await commitsPage(repo.owner, repo.repo, token, { page: String(newest.lastPage) });
    if (oldest === null || oldest === "empty") return "unavailable";
    return { firstCommitAt: commitDate(oldest.commits[0]), judgingCommits };
  } catch {
    return "unavailable";
  }
}

export const COMMIT_CALLS_PER_REPO = 3;
export const PROJECT_PAGES_PER_BATCH = 20;
