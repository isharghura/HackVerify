import { NO_GITHUB } from "./env";

const RESERVED = new Set(["www", "secure", "help", "info", "api", "blog"]);

// "https://Foo.devpost.com/project-gallery?x=1" -> "https://foo.devpost.com", or null if not a hackathon link.
export function cleanDevpostLink(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase();
    const match = host.match(/^([a-z0-9-]+)\.devpost\.com$/);
    if (!match || RESERVED.has(match[1])) return null;
    return `https://${host}`;
  } catch {
    return null;
  }
}

export function hackathonName(devpostLink: string): string {
  return new URL(devpostLink).hostname.replace(/\.devpost\.com$/, "");
}

export function isHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

// Only fetch Devpost project pages, never arbitrary URLs pulled from a page.
export function cleanProjectLink(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base);
    if (url.hostname !== "devpost.com" || !url.pathname.startsWith("/software/")) return null;
    url.protocol = "https:";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

// Re-serializing through URL percent-encodes quotes and brackets, so stored links are safe to render.
export function cleanGithubLink(raw: string | null): string {
  if (!raw) return NO_GITHUB;
  try {
    const url = new URL(raw);
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return NO_GITHUB;
    if (url.protocol !== "https:" && url.protocol !== "http:") return NO_GITHUB;
    return url.href;
  } catch {
    return NO_GITHUB;
  }
}

export function repoFromGithubLink(link: string): { owner: string; repo: string } | null {
  try {
    const [owner, repo] = new URL(link).pathname.split("/").filter(Boolean);
    if (!owner || !repo) return null;
    return { owner, repo: repo.replace(/\.git$/, "") };
  } catch {
    return null;
  }
}

export function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
