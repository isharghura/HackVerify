import { cleanGithubLink, cleanProjectLink } from "./links";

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

export const PROJECT_PAGES_PER_BATCH = 20;
