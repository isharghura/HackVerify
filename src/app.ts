import { Hono } from "hono";
import type { Context } from "hono";
import { FETCH_BUDGET, NO_GITHUB, now, type AppEnv } from "./env";
import { cleanDevpostLink, hackathonName, isHttpUrl, parseJsonArray } from "./links";
import { COMMIT_CALLS_PER_REPO, PROJECT_PAGES_PER_BATCH, checkRepo, githubLinkFor, mapPool, scrapeDates, scrapeProjects, type CommitVerdict } from "./scrape";
import { endSession, newOAuthState, readSession, requireUser, startSession, takeOAuthState } from "./session";

const app = new Hono<AppEnv>();

type User = { linkedin_id: string; full_name: string | null; email: string | null };
type Hackathon = {
  devpost_link: string;
  linkedin_id: string | null;
  created_at: string;
  last_scraped_at: string | null;
  datesandtimes: string;
  judging_end: string | null;
  hacking_start: string | null;
  project_links: string;
  github_links: string;
  commit_validity_status: string;
};

const getUser = (c: Context<AppEnv>, linkedinId: string) =>
  c.env.DB.prepare("SELECT linkedin_id, full_name, email FROM users WHERE linkedin_id = ?").bind(linkedinId).first<User>();

// A hackathon row only exists once its organizer is approved, and only its owner may see or refresh it.
const getOwnedHackathon = (c: Context<AppEnv>, devpostLink: string) =>
  c.env.DB.prepare("SELECT * FROM devpost_hackathons WHERE devpost_link = ? AND linkedin_id = ?")
    .bind(devpostLink, c.get("linkedinId"))
    .first<Hackathon>();

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

// When Devpost has no judging period, assume judging wraps up 48 hours after the submission deadline.
const DEFAULT_JUDGING_HOURS = 48;

// The windows the commit check uses, or null if the submission dates are missing.
function hackathonWindow(h: Hackathon) {
  const dates = parseJsonArray(h.datesandtimes);
  const submissionsOpen = Date.parse(String(dates[0]));
  const deadline = Date.parse(String(dates[1]));
  if (dates.length !== 2 || Number.isNaN(submissionsOpen) || Number.isNaN(deadline)) return null;
  const organizerStart = h.hacking_start ? Date.parse(h.hacking_start) : NaN;
  const startConfirmed = !Number.isNaN(organizerStart) && organizerStart < deadline;
  const start = startConfirmed ? organizerStart : submissionsOpen;
  const fromDevpost = h.judging_end ? Date.parse(h.judging_end) : NaN;
  const useDevpost = !Number.isNaN(fromDevpost) && fromDevpost > deadline;
  const judgingEnd = useDevpost ? fromDevpost : deadline + DEFAULT_JUDGING_HOURS * 3600 * 1000;
  const iso = (ms: number) => new Date(ms).toISOString();
  return { start: iso(start), startConfirmed, deadline: iso(deadline), judgingEnd: iso(judgingEnd), judgingFromDevpost: useDevpost };
}

const startIndex = (raw: unknown, max: number) => {
  const n = Number(raw ?? 0);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : 0;
};

// ---------- LinkedIn sign-in ----------

const redirectUri = (c: Context<AppEnv>) => new URL("/auth/linkedin/callback", c.req.url).href;

app.get("/auth/linkedin", (c) => {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: c.env.LINKEDIN_CLIENT_ID,
    redirect_uri: redirectUri(c),
    scope: "openid profile email",
    state: newOAuthState(c),
  });
  return c.redirect(`https://www.linkedin.com/oauth/v2/authorization?${params}`);
});

app.get("/auth/linkedin/callback", async (c) => {
  const expectedState = takeOAuthState(c);
  const { code, state, error } = c.req.query();
  if (error) return c.redirect("/");
  if (!code || !state || state !== expectedState) return c.text("Sign-in expired, please try again.", 400);

  const tokenRes = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(c),
      client_id: c.env.LINKEDIN_CLIENT_ID,
      client_secret: c.env.LINKEDIN_CLIENT_SECRET,
    }),
  });
  const token = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!token.access_token) {
    console.error("linkedin token error", tokenRes.status, token.error_description);
    return c.text("LinkedIn sign-in failed, please try again.", 400);
  }

  const profileRes = await fetch("https://api.linkedin.com/v2/userinfo", {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  const profile = (await profileRes.json().catch(() => ({}))) as { sub?: string; name?: string; email?: string; picture?: string };
  if (!profile.sub) {
    console.error("linkedin profile error", profileRes.status);
    return c.text("Could not read your LinkedIn profile, please try again.", 400);
  }

  // The LinkedIn token is only used once, right here, so it is never stored.
  await c.env.DB.prepare(
    `INSERT INTO users (linkedin_id, full_name, email, picture) VALUES (?, ?, ?, ?)
     ON CONFLICT (linkedin_id) DO UPDATE SET full_name = excluded.full_name, email = excluded.email, picture = excluded.picture`,
  )
    .bind(profile.sub, profile.name ?? "", profile.email ?? "", profile.picture ?? null)
    .run();

  await startSession(c, profile.sub);
  return c.redirect("/dashboard");
});

app.get("/check-auth", async (c) => {
  const linkedinId = await readSession(c);
  const user = linkedinId ? await getUser(c, linkedinId) : null;
  if (!user) return c.json({ status: "unauthenticated" }, 401);
  return c.json({
    status: "authenticated",
    user: { email: user.email, name: user.full_name, linkedin_id: user.linkedin_id },
  });
});

app.post("/logout", (c) => {
  endSession(c);
  return c.json({ message: "Logged out" });
});

// ---------- Dashboard ----------

app.get("/dashboard", async (c) => {
  const linkedinId = await readSession(c);
  const user = linkedinId ? await getUser(c, linkedinId) : null;
  if (!user) return c.redirect("/auth/linkedin");

  const shell = await c.env.ASSETS.fetch(new Request(new URL("/dashboard-shell", c.req.url)));
  const page = new HTMLRewriter()
    .on("body", {
      element(el) {
        el.setAttribute("data-linkedin-id", user.linkedin_id);
      },
    })
    .on("#user-name", {
      element(el) {
        el.setInnerContent(user.full_name || user.email || "organizer");
      },
    })
    .transform(shell);

  return new Response(page.body, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
});

app.post("/submissions", requireUser, async (c) => {
  const body = await readJson(c);
  const devpost = cleanDevpostLink(body?.devpost);
  if (!devpost) return c.json({ error: "Please enter your hackathon's Devpost link, like https://yourhackathon.devpost.com" }, 400);
  if (!isHttpUrl(body?.website)) return c.json({ error: "Please enter your hackathon's website link." }, 400);
  const website = (body!.website as string).trim();

  const linkedinId = c.get("linkedinId");
  const user = await getUser(c, linkedinId);
  if (!user) return c.json({ error: "user not found" }, 404);

  const last = await c.env.DB.prepare("SELECT created_at FROM rate_limits WHERE client_id = ? AND endpoint = 'submissions'")
    .bind(linkedinId)
    .first<{ created_at: string }>();
  if (last && Date.now() - Date.parse(last.created_at) < 5 * 60 * 1000) {
    return c.json({ error: "Only 1 submission allowed every 5 minutes." }, 429);
  }

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO rate_limits (client_id, endpoint, created_at) VALUES (?, 'submissions', ?)
       ON CONFLICT (client_id, endpoint) DO UPDATE SET created_at = excluded.created_at`,
    ).bind(linkedinId, now()),
    c.env.DB.prepare(
      `INSERT INTO interested_organizers (linkedin_id, devpost, website, email, name) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (linkedin_id, devpost) DO UPDATE SET website = excluded.website, email = excluded.email, name = excluded.name`,
    ).bind(linkedinId, devpost, website, user.email, user.full_name),
  ]);

  return c.json({ message: "submission successful!" });
});

app.get("/user-hackathons/:linkedinId", requireUser, async (c) => {
  if (c.req.param("linkedinId") !== c.get("linkedinId")) return c.json({ error: "Not your hackathons." }, 403);
  const { results } = await c.env.DB.prepare(
    "SELECT devpost_link, linkedin_id, created_at FROM devpost_hackathons WHERE linkedin_id = ? ORDER BY created_at DESC",
  )
    .bind(c.get("linkedinId"))
    .all<{ devpost_link: string; linkedin_id: string; created_at: string }>();
  return c.json(results.map((h) => ({ ...h, name: hackathonName(h.devpost_link) })));
});

app.get("/hackathon-details", requireUser, async (c) => {
  const link = cleanDevpostLink(c.req.query("link"));
  if (!link) return c.json({ error: "devpost link parameter 'link' is required" }, 400);
  const h = await getOwnedHackathon(c, link);
  if (!h) return c.json({ message: "no data found for this hackathon yet", data_exists: false, devpost_link: link });

  const projects = parseJsonArray(h.project_links);
  const dates = parseJsonArray(h.datesandtimes);
  const window = hackathonWindow(h);
  return c.json({
    data_exists: true,
    devpost_link: link,
    project_count: projects.length,
    last_scraped_at: h.last_scraped_at,
    datesandtimes: dates.length === 2 ? dates : null,
    hacking_start: window?.start ?? null,
    hacking_start_confirmed: window?.startConfirmed ?? false,
    judging_end: window?.judgingEnd ?? null,
    judging_from_devpost: window?.judgingFromDevpost ?? false,
    project_links: projects,
    github_links: parseJsonArray(h.github_links),
    commit_validity_status: parseJsonArray(h.commit_validity_status),
  });
});

// Organizer confirms when hacking began. Clears the commit check so the dashboard re-runs it.
app.post("/hackathon-start", requireUser, async (c) => {
  const body = await readJson(c);
  const link = cleanDevpostLink(body?.devpost_link);
  if (!link) return c.json({ error: "devpost_link is required" }, 400);
  const h = await getOwnedHackathon(c, link);
  if (!h) return c.json({ error: "This hackathon is not verified for your account yet." }, 403);

  const start = Date.parse(String(body?.hacking_start));
  const window = hackathonWindow(h);
  if (Number.isNaN(start)) return c.json({ error: "Please enter a valid date and time." }, 400);
  if (!window) return c.json({ error: "Refresh the hackathon data first, so we know the submission deadline." }, 400);
  const deadline = Date.parse(window.deadline);
  if (start >= deadline) return c.json({ error: "Hacking has to start before the submission deadline." }, 400);
  if (deadline - start > 30 * 24 * 3600 * 1000) return c.json({ error: "That is more than 30 days before the deadline." }, 400);

  await c.env.DB.prepare("UPDATE devpost_hackathons SET hacking_start = ?, commit_validity_status = '[]' WHERE devpost_link = ?")
    .bind(new Date(start).toISOString(), link)
    .run();
  return c.json({ hacking_start: new Date(start).toISOString() });
});

// ---------- Refreshing a hackathon: three steps, the last two in batches ----------

// Step 1: dates + every project link. Resets the later steps.
app.post("/scrape_devpost_link", requireUser, async (c) => {
  const link = cleanDevpostLink((await readJson(c))?.devpost_link);
  if (!link) return c.json({ error: "devpost_link is required" }, 400);
  if (!(await getOwnedHackathon(c, link))) return c.json({ error: "This hackathon is not verified for your account yet." }, 403);

  const { submissions: dates, judging } = await scrapeDates(link);
  const judgingEnd = judging.length > 0 ? judging[judging.length - 1] : null;
  const { projects, truncated } = await scrapeProjects(link, FETCH_BUDGET - 1);
  // Devpost being down or changing its markup must not wipe the last good results.
  if (projects.length === 0) {
    return c.json({ error: "Could not read any projects from Devpost right now. Your existing results were kept." }, 502);
  }

  await c.env.DB.prepare(
    `UPDATE devpost_hackathons SET project_links = ?, datesandtimes = ?, judging_end = ?, last_scraped_at = ?, github_links = '[]', commit_validity_status = '[]'
     WHERE devpost_link = ?`,
  )
    .bind(JSON.stringify(projects), JSON.stringify(dates), judgingEnd, now(), link)
    .run();

  return c.json({
    message: `Found ${projects.length} projects${truncated ? " (gallery too large, stopped early)" : ""}.`,
    project_links: projects,
    dates_found: dates.length === 2,
    judging_found: judgingEnd !== null,
  });
});

// Step 2: GitHub link from each project page, starting at `start`. Call again with `next` until `done`.
app.post("/get_all_github_links", requireUser, async (c) => {
  const body = await readJson(c);
  const link = cleanDevpostLink(body?.devpost_link);
  if (!link) return c.json({ error: "devpost_link is required" }, 400);
  const h = await getOwnedHackathon(c, link);
  if (!h) return c.json({ error: "This hackathon is not verified for your account yet." }, 403);

  const projects = parseJsonArray(h.project_links).filter((p): p is string => typeof p === "string");
  const existing = parseJsonArray(h.github_links);
  const start = startIndex(body?.start, existing.length);
  const batch = projects.slice(start, start + PROJECT_PAGES_PER_BATCH);
  // Gently: Devpost starts refusing pages after a burst of requests.
  const found = await mapPool(batch, 2, githubLinkFor);

  // Keep everything up to the first page Devpost refused; the client retries from there after a pause.
  const refused = found.indexOf(null);
  const kept = (refused === -1 ? found : found.slice(0, refused)) as string[];
  const githubLinks = [...existing.slice(0, start), ...kept];
  const next = start + kept.length;

  if (kept.length > 0 || start < existing.length) {
    await c.env.DB.prepare("UPDATE devpost_hackathons SET github_links = ? WHERE devpost_link = ?")
      .bind(JSON.stringify(githubLinks), link)
      .run();
  }

  const progress = { github_links: githubLinks, next, total: projects.length, done: next >= projects.length };
  if (refused === -1) return c.json(progress);
  // Devpost is pushing back. 503 with retry tells the dashboard to wait and call again from `next`.
  return c.json({ ...progress, retry: true, error: "Devpost is rate limiting us, waiting before trying again." }, 503);
});

// Step 3: commit check per project. true = clean, "NA" = no repo, otherwise why it's flagged:
// "early" (commits before the start), "judging" (commits between the deadline and the end of judging), "both",
// or "unavailable" (repo deleted or private).
app.post("/validate_commits", requireUser, async (c) => {
  const body = await readJson(c);
  const link = cleanDevpostLink(body?.devpost_link_to_check);
  if (!link) return c.json({ error: "Missing 'devpost_link_to_check' in JSON body" }, 400);
  const h = await getOwnedHackathon(c, link);
  if (!h) return c.json({ error: "This hackathon is not verified for your account yet." }, 403);

  const githubLinks = parseJsonArray(h.github_links);
  const save = (status: unknown[]) =>
    c.env.DB.prepare("UPDATE devpost_hackathons SET commit_validity_status = ? WHERE devpost_link = ?")
      .bind(JSON.stringify(status), link)
      .run();

  if (githubLinks.length === 0) {
    await save([]);
    return c.json({ message: "no GitHub links to process", commit_validity_status: [], next: 0, total: 0, done: true });
  }

  const window = hackathonWindow(h);
  if (!window) {
    return c.json({ error: "Hackathon start and end dates are missing. Refresh the hackathon data first." }, 400);
  }

  const existing = parseJsonArray(h.commit_validity_status);
  const from = startIndex(body?.start, existing.length);

  // Spend the fetch budget on repos; projects without one cost nothing.
  const jobs: { link: unknown; checkRepo: boolean }[] = [];
  let budget = FETCH_BUDGET;
  for (let i = from; i < githubLinks.length; i++) {
    const gh = githubLinks[i];
    const checkRepo = typeof gh === "string" && gh !== NO_GITHUB;
    if (checkRepo && budget < COMMIT_CALLS_PER_REPO) break;
    if (checkRepo) budget -= COMMIT_CALLS_PER_REPO;
    jobs.push({ link: gh, checkRepo });
  }

  // Each repo makes 2 requests at once, so 3 repos at a time stays within 6 open connections.
  const results = await mapPool(jobs, 3, async ({ link: gh, checkRepo: hasRepo }): Promise<CommitVerdict | "NA"> => {
    if (gh === NO_GITHUB) return "NA";
    if (!hasRepo) return "unavailable";
    return checkRepo(gh as string, c.env.GITHUB_API_TOKEN, window);
  });

  const status = [...existing.slice(0, from), ...results];
  await save(status);

  const next = from + jobs.length;
  return c.json({
    devpost_link: link,
    commit_validity_status: status,
    next,
    total: githubLinks.length,
    done: next >= githubLinks.length,
  });
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Something went wrong on our end, please try again." }, 500);
});

export default app;
