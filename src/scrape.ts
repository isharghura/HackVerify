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

// Start and end of the "Submissions" row on <hackathon>/details/dates.
export async function scrapeDates(devpostLink: string): Promise<string[]> {
  const res = await fetch(`${devpostLink}/details/dates`, { headers: HEADERS });
  if (!res.ok) return [];

  const rows: { submissions: boolean; dates: string[] }[] = [];
  let row: { submissions: boolean; dates: string[] } | null = null;
  let text = "";

  await rewrite(
    res,
    new HTMLRewriter()
      .on("tr", {
        element() {
          row = { submissions: false, dates: [] };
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
            if (text.trim() === "Submissions" && row) row.submissions = true;
            text = "";
          }
        },
      }),
  );

  return rows.find((r) => r.submissions && r.dates.length > 0)?.dates ?? [];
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

// Oldest and newest commit dates. Two calls: with per_page=1, the "last" page holds the first commit.
export async function commitRange(githubLink: string, token: string): Promise<{ first: string; last: string } | null> {
  const repo = repoFromGithubLink(githubLink);
  if (!repo) return null;
  const headers = {
    ...HEADERS,
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
  };
  const dateOf = (commits: any[], i: number): string | null => commits?.[i]?.commit?.author?.date ?? null;

  try {
    const url = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/commits?per_page=1`;
    const newestRes = await fetch(url, { headers });
    if (!newestRes.ok) return null;
    const newest = (await newestRes.json()) as any[];
    const last = dateOf(newest, 0);
    if (!last) return null;

    const lastPage = newestRes.headers.get("Link")?.match(/<([^>]+)>;\s*rel="last"/)?.[1];
    if (!lastPage) return { first: last, last };
    if (new URL(lastPage).hostname !== "api.github.com") return null;

    const oldestRes = await fetch(lastPage, { headers });
    if (!oldestRes.ok) return null;
    const oldest = (await oldestRes.json()) as any[];
    const first = dateOf(oldest, oldest.length - 1);
    return first ? { first, last } : null;
  } catch {
    return null;
  }
}

export const COMMIT_CALLS_PER_REPO = 2;
export const PROJECT_PAGES_PER_BATCH = 20;
