// Do a project's "Try it out" links load? (#57) Only the status is kept, never the page.
// The links come from Devpost pages anyone can edit, so only public web addresses are fetched: never this machine,
// a private network or a cloud metadata address, checked again after DNS.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const TIMEOUT_MS = 12_000;
const AT_ONCE = 8;
const MAX_REDIRECTS = 5;

// 10/8, 172.16/12, 192.168/16, 127/8, 169.254/16 (metadata), 100.64/10, 0/8, and IPv6 loopback, link-local, private.
export function isPrivateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::1" || v6 === "::" || v6.startsWith("fe80:") || v6.startsWith("fc") || v6.startsWith("fd");
}

async function publicHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return false;
  if (isIP(host)) return !isPrivateAddress(host);
  try {
    const addresses = await lookup(host, { all: true });
    return addresses.length > 0 && addresses.every((a) => !isPrivateAddress(a.address));
  } catch {
    return null; // no such host
  }
}

// ok: it loaded (2xx after redirects). down: no such site, no answer, or an error page (404, 5xx).
// refused: the site answered but turned away an automated visit (401, 403, 429), so a person may still get in.
export async function checkLink(url) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let parsed;
    try {
      parsed = new URL(current);
    } catch {
      return { url, result: "down", why: "not a web address" };
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { url, result: "down", why: "not a web address" };
    const open = await publicHost(parsed.hostname);
    if (open === null) return { url, result: "down", why: "no such site" };
    if (!open) return { url, result: "down", why: "not a public address" };
    try {
      const res = await fetch(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "User-Agent": "Mozilla/5.0 (compatible; HackVerify link check)", Accept: "text/html,*/*" },
      });
      await res.body?.cancel().catch(() => {});
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location"), current).href;
        continue;
      }
      if (res.ok) return { url, result: "ok", status: res.status };
      if ([401, 403, 429].includes(res.status)) return { url, result: "refused", status: res.status };
      return { url, result: "down", status: res.status };
    } catch (e) {
      return { url, result: "down", why: e?.name === "TimeoutError" ? "no answer in 12 seconds" : "couldn't connect" };
    }
  }
  return { url, result: "down", why: "too many redirects" };
}

// projects: [{ id, demo_links }] -> findings, one per project with links.
export async function demoChecks(projects) {
  const jobs = projects.flatMap((p) => (p.demo_links ?? []).map((url) => ({ id: p.id, url })));
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await checkLink(jobs[i].url);
    }
  }));
  const byProject = new Map();
  jobs.forEach((j, i) => byProject.set(j.id, [...(byProject.get(j.id) ?? []), results[i]]));
  return [...byProject].map(([id, links]) => ({ project_id: id, kind: "demo_check", strength: "info", details: { links } }));
}
