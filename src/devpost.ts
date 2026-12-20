import { NO_GITHUB } from "./env";
import { cleanGithubLink } from "./links";
import { HEADERS } from "./scrape";

async function rewrite(res: Response, rewriter: HTMLRewriter) {
  await rewriter.transform(res).arrayBuffer();
}

const USERNAME = /^[A-Za-z0-9_.-]{1,64}$/;

export type ProjectPage = {
  github: string; // cleaned GitHub link, or NO_GITHUB
  title: string | null;
  tagline: string | null;
  members: string[]; // Devpost usernames
  videoId: string | null; // 'youtube:<id>' or 'vimeo:<id>'
  event: string | null; // the hackathon it was submitted to
  eventUrl: string | null;
  photos: string[]; // screenshots: their original files on Devpost's CDN, at most MAX_PHOTOS
  builtWith: string[]; // "Built with" tags
  demoLinks: string[]; // "Try it out" links other than GitHub
};

const MAX_TAGS = 40;
const MAX_DEMO_LINKS = 5;

// A "Try it out" link worth loading: http(s), not the repo (checked on its own) and not Devpost itself.
export function cleanDemoLink(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase();
    if (host === "github.com" || host === "www.github.com" || host === "devpost.com" || host.endsWith(".devpost.com")) return null;
    return url.href.slice(0, 500);
  } catch {
    return null;
  }
}

// Screenshots kept per project. Teams show their best ones first.
export const MAX_PHOTOS = 6;

// A screenshot's original file, only on Devpost's CDN, since these URLs are fetched (HEAD) later.
// https://d112y698adiu2z.cloudfront.net/photos/production/software_photos/003/322/034/datas/original.jpg
export function cleanPhotoLink(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !/^[a-z0-9]+\.cloudfront\.net$/.test(url.hostname)) return null;
    if (!/^\/photos\/production\/software_photos\/[\d/]+\/datas\/original\.(png|jpe?g|gif|webp)$/i.test(url.pathname)) return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

// The demo video, as an id that's the same however it was embedded.
export function videoIdFrom(src: string | null): string | null {
  if (!src) return null;
  try {
    const url = new URL(src, "https://devpost.com");
    const yt = url.hostname.endsWith("youtube.com") || url.hostname.endsWith("youtube-nocookie.com")
      ? url.pathname.match(/^\/embed\/([\w-]{6,})/)
      : url.hostname === "youtu.be" ? url.pathname.match(/^\/([\w-]{6,})/) : null;
    if (yt) return `youtube:${yt[1]}`;
    const vimeo = url.hostname.endsWith("vimeo.com") ? url.pathname.match(/\/(?:video\/)?(\d{5,})/) : null;
    if (vimeo) return `vimeo:${vimeo[1]}`;
  } catch {
    // not a URL
  }
  return null;
}

// A Devpost project page: its GitHub link, and what's needed to compare it with the team's older work.
// null means the page could not be loaded (rate limited, bot check, outage), so try again later.
// A deleted project (404) really has nothing.
export async function readProjectPage(projectLink: string): Promise<ProjectPage | null> {
  try {
    const res = await fetch(projectLink, { headers: HEADERS });
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel();
      return { github: NO_GITHUB, title: null, tagline: null, members: [], videoId: null, event: null, eventUrl: null, photos: [], builtWith: [], demoLinks: [] };
    }
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    let linkedGithub: string | null = null; // from the project's own links
    let anyGithub: string | null = null; // anywhere on the page, as before
    let title = "";
    let tagline = "";
    let videoId: string | null = null;
    let eventUrl: string | null = null;
    let event = "";
    const members = new Set<string>();
    const photos = new Set<string>();
    const builtWith: string[] = [];
    let tag: string | null = null;
    const demoLinks = new Set<string>();
    await rewrite(
      res,
      new HTMLRewriter()
        .on(".app-links a[href*='github.com']", {
          element(el) {
            linkedGithub ??= el.getAttribute("href");
          },
        })
        .on(".app-links a[href]", {
          element(el) {
            const link = cleanDemoLink(el.getAttribute("href"));
            if (link && demoLinks.size < MAX_DEMO_LINKS) demoLinks.add(link);
          },
        })
        .on("#built-with .cp-tag", {
          element(el) {
            tag = "";
            el.onEndTag(() => {
              const t = decode(tag ?? "").slice(0, 60);
              if (t && builtWith.length < MAX_TAGS && !builtWith.includes(t)) builtWith.push(t);
              tag = null;
            });
          },
          text(t) {
            if (tag !== null) tag += t.text;
          },
        })
        .on("a[href*='github.com']", {
          element(el) {
            anyGithub ??= el.getAttribute("href");
          },
        })
        .on("#app-title", {
          text(t) {
            title += t.text;
          },
        })
        .on("#software-header p.large", {
          text(t) {
            tagline += t.text;
          },
        })
        .on("#app-team a.user-profile-link", {
          element(el) {
            try {
              const name = new URL(el.getAttribute("href") ?? "", "https://devpost.com").pathname.split("/")[1];
              if (name && USERNAME.test(name)) members.add(name);
            } catch {
              // skip
            }
          },
        })
        .on("#submissions a", {
          element(el) {
            eventUrl ??= el.getAttribute("href");
          },
          text(t) {
            if (!event.trim()) event += t.text;
          },
        })
        .on("#gallery a[href]", {
          element(el) {
            const photo = cleanPhotoLink(el.getAttribute("href"));
            if (photo && photos.size < MAX_PHOTOS) photos.add(photo);
          },
        })
        .on("iframe", {
          element(el) {
            videoId ??= videoIdFrom(el.getAttribute("src")) ?? videoIdFrom(el.getAttribute("data-src"));
          },
        }),
    );
    return {
      github: cleanGithubLink(linkedGithub ?? anyGithub),
      title: decode(title) || null,
      tagline: decode(tagline) || null,
      members: [...members].slice(0, 10),
      videoId,
      event: decode(event).slice(0, 200) || null,
      eventUrl: eventUrl && /^https:\/\/[a-z0-9-]+\.devpost\.com\/?$/.test(eventUrl) ? eventUrl : null,
      photos: [...photos],
      builtWith,
      demoLinks: [...demoLinks],
    };
  } catch {
    return null;
  }
}

export type PortfolioProject = { id: number; url: string; name: string; tagline: string; event: string | null; event_url: string | null };
export type Profile = { missing: boolean; github: string | null; projects: PortfolioProject[] };

// A member's Devpost portfolio: every project card, with Devpost's software id (bigger = made later).
// null means the page could not be loaded, so try again later.
export async function readProfile(username: string): Promise<Profile | null> {
  if (!USERNAME.test(username)) return { missing: true, github: null, projects: [] };
  try {
    const res = await fetch(`https://devpost.com/${encodeURIComponent(username)}`, { headers: HEADERS });
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel();
      return { missing: true, github: null, projects: [] };
    }
    if (!res.ok) {
      console.error("devpost profile refused", res.status);
      await res.body?.cancel();
      return null;
    }
    // Each card: <a class="link-to-software" href="/software/..."> <div id="software_<id>" class="software-entry">
    // <h5>name</h5> <p class="tagline">...</p>, and on some (winners) a JSON-LD script naming the hackathon.
    type Card = { id: number; url: string; name: string; tagline: string; ld: string };
    const cards: Card[] = [];
    let card: Card | null = null;
    let href = "";
    let github: string | null = null;
    await rewrite(
      res,
      new HTMLRewriter()
        .on("a.link-to-software", {
          element(el) {
            href = el.getAttribute("href") ?? "";
          },
        })
        .on(".software-entry", {
          element(el) {
            const id = Number((el.getAttribute("id") ?? "").replace("software_", ""));
            card = { id, url: href, name: "", tagline: "", ld: "" };
            cards.push(card);
          },
        })
        .on(".software-entry h5", {
          text(t) {
            if (card) card.name += t.text;
          },
        })
        .on(".software-entry p.tagline", {
          text(t) {
            if (card) card.tagline += t.text;
          },
        })
        .on(".software-entry script", {
          text(t) {
            if (card) card.ld += t.text;
          },
        })
        .on("#portfolio-user-links a[href*='github.com/']", {
          element(el) {
            github ??= el.getAttribute("href");
          },
        }),
    );
    const projects = cards.flatMap((c) => {
      let url: string;
      try {
        const u = new URL(c.url, "https://devpost.com");
        if (u.hostname !== "devpost.com" || !u.pathname.startsWith("/software/")) return [];
        url = `https://devpost.com${u.pathname.replace(/\/$/, "")}`;
      } catch {
        return [];
      }
      if (!Number.isFinite(c.id) || c.id <= 0) return [];
      let event: { name?: string; url?: string } | undefined;
      try {
        event = (JSON.parse(c.ld) as { subjectOf?: { name?: string; url?: string }[] }).subjectOf?.[0];
      } catch {
        // no JSON-LD on this card
      }
      return [{
        id: c.id,
        url,
        name: decode(c.name).slice(0, 200),
        tagline: decode(c.tagline).slice(0, 300),
        event: event?.name ?? null,
        event_url: event?.url ?? null,
      }];
    });
    const cleanGithub = github ? cleanGithubLink(github) : NO_GITHUB;
    return { missing: false, github: cleanGithub === NO_GITHUB ? null : cleanGithub, projects: projects.slice(0, 100) };
  } catch {
    return null;
  }
}

// A screenshot's ETag from Devpost's CDN, which for these files is the MD5 of their bytes: the same image uploaded
// to two projects has the same one. HEAD only, so nothing is downloaded. '' when the file is gone,
// null when the CDN didn't answer (try again later).
export async function photoEtag(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { method: "HEAD" });
    await res.body?.cancel();
    if (res.status === 403 || res.status === 404 || res.status === 410) return "";
    if (!res.ok) return null;
    const etag = (res.headers.get("ETag") ?? "").replace(/^W\//, "").replace(/"/g, "").slice(0, 100);
    return etag || "";
  } catch {
    return null;
  }
}

// HTMLRewriter hands over text as written in the HTML, entities included.
function decode(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
