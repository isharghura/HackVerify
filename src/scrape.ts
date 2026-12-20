import { cleanGithubLink, cleanProjectLink, repoFromGithubLink } from "./links";

const HEADERS = { "User-Agent": "HackVerify (+https://hackverify.pages.dev)" };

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
  if (!res.ok) return null;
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

// Was anything committed in [since, until)? true / false, or null if the repo can't be read.
async function hasCommits(owner: string, repo: string, token: string, since: string | null, until: string): Promise<boolean | null> {
  const params = new URLSearchParams({ per_page: "1", until });
  if (since) params.set("since", since);
  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?${params}`,
    { headers: { ...HEADERS, Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` } },
  );
  if (res.status === 409) return false; // empty repo
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const commits = (await res.json()) as unknown[];
  return Array.isArray(commits) && commits.length > 0;
}

export type CommitVerdict = true | "early" | "judging" | "both" | "unavailable";

// Two questions per repo: any commits before the hackathon started? Any between the deadline and the end of judging?
// Commits after judging are fine (people keep working on projects).
export async function checkRepo(
  githubLink: string,
  token: string,
  window: { start: string; deadline: string; judgingEnd: string },
): Promise<CommitVerdict> {
  const repo = repoFromGithubLink(githubLink);
  if (!repo) return "unavailable";
  try {
    const [early, judging] = await Promise.all([
      hasCommits(repo.owner, repo.repo, token, null, window.start),
      hasCommits(repo.owner, repo.repo, token, window.deadline, window.judgingEnd),
    ]);
    if (early === null || judging === null) return "unavailable";
    if (early && judging) return "both";
    if (early) return "early";
    if (judging) return "judging";
    return true;
  } catch {
    return "unavailable";
  }
}

export const COMMIT_CALLS_PER_REPO = 2;
export const PROJECT_PAGES_PER_BATCH = 20;
