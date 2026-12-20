import { Hono } from "hono";
import type { Context } from "hono";
import { FETCH_BUDGET, NO_GITHUB, now, type AppEnv } from "./env";
import { cleanDevpostLink, hackathonName, parseJsonArray } from "./links";
import { ACCOUNTS_PER_QUERY, REPOS_PER_BATCH, accountRepos, repoSignals } from "./github";
import { photoEtag, readProfile, readProjectPage } from "./devpost";
import {
  accountsNeedingRepos,
  loadMemberRepos,
  loadPhotoEtags,
  loadProfiles,
  loadReport,
  loadSoftware,
  membersNeedingProfiles,
  progress,
  projectsNeedingPage,
  projectsNeedingRepoCheck,
  projectsNeedingTeamCheck,
  saveGallery,
  savePhotoEtags,
  saveAccountRepos,
  saveProfiles,
  saveProjectPages,
  saveRepoSignals,
  saveSoftware,
  saveTeamFindings,
  teamProgress,
} from "./projects";
import { MARGIN_DAYS, RUN_REUSE_HOURS, createRun, dispatch, failRun, latestRun, saveResults, signatureOk, workList, type Run } from "./similarity";
import { olderProjectFindings, olderRepoFindings, photosToCompare } from "./team";
import { HEADERS, PROJECT_PAGES_PER_BATCH, mapPool, scrapeDates, scrapeProjects } from "./scrape";
import {
  accountOwner,
  endSession,
  ensureOwner,
  identify,
  newOAuthState,
  readSession,
  readVisitor,
  startSession,
  takeOAuthState,
  visitorOwner,
} from "./session";

const app = new Hono<AppEnv>();

type User = { linkedin_id: string; full_name: string | null; email: string | null };
// A check joined with the shared hackathon data it reads.
type Check = {
  id: string;
  check_start: string | null;
  max_team_size: number | null;
  devpost_link: string;
  created_at: string;
  last_scraped_at: string | null;
  datesandtimes: string;
  judging_end: string | null;
};

// Abuse limits, since checks need no account. The GitHub token allows 5,000 calls an hour across everyone.
const NEW_HACKATHONS_PER_IP_PER_DAY = 5;
const REFRESH_COOLDOWN_MINUTES = 30;

const getUser = (c: Context<AppEnv>, linkedinId: string) =>
  c.env.DB.prepare("SELECT linkedin_id, full_name, email FROM users WHERE linkedin_id = ?").bind(linkedinId).first<User>();

// Only the check's owner may see it or work on it.
async function getCheck(c: Context<AppEnv>): Promise<Check | null> {
  const owner = c.get("owner");
  if (!owner) return null;
  return c.env.DB.prepare(
    `SELECT k.id, k.hacking_start AS check_start, k.max_team_size, h.devpost_link, k.created_at, h.last_scraped_at, h.datesandtimes, h.judging_end
     FROM checks k JOIN devpost_hackathons h ON h.devpost_link = k.hackathon WHERE k.id = ? AND k.owner = ?`,
  )
    .bind(c.req.param("id"), owner)
    .first<Check>();
}

const publicRun = (run: Run | null) =>
  run && {
    status: run.status,
    done: run.done,
    total: run.total,
    snapshot_at: run.snapshot_at,
    created_at: run.created_at,
    finished_at: run.finished_at,
    error: run.error,
    stats: run.stats ? JSON.parse(run.stats) : null,
  };

const notFound = (c: Context<AppEnv>) => c.json({ error: "Check not found. It may have been run in another browser." }, 404);

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

async function turnstileOk(c: Context<AppEnv>, token: unknown): Promise<boolean> {
  if (typeof token !== "string" || !token) return false;
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: c.env.TURNSTILE_SECRET_KEY, response: token, remoteip: c.req.header("CF-Connecting-IP") }),
    });
    const result = (await res.json()) as { success?: boolean };
    return result.success === true;
  } catch {
    return false;
  }
}

// Rate limits key on a keyed hash of the IP, so the database never holds anyone's address.
async function ipKey(c: Context<AppEnv>): Promise<string> {
  const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(c.env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return [...new Uint8Array(mac)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// When Devpost has no judging period, assume judging wraps up 48 hours after the submission deadline.
const DEFAULT_JUDGING_HOURS = 48;

// The windows the report uses, or null if the submission dates are missing.
// The start is this person's own (from their check), else when Devpost submissions opened.
function hackathonWindow(h: Check) {
  const dates = parseJsonArray(h.datesandtimes);
  const submissionsOpen = Date.parse(String(dates[0]));
  const deadline = Date.parse(String(dates[1]));
  if (dates.length !== 2 || Number.isNaN(submissionsOpen) || Number.isNaN(deadline)) return null;
  const ownStart = h.check_start ? Date.parse(h.check_start) : NaN;
  const startConfirmed = !Number.isNaN(ownStart) && ownStart < deadline;
  const start = startConfirmed ? ownStart : submissionsOpen;
  const fromDevpost = h.judging_end ? Date.parse(h.judging_end) : NaN;
  const useDevpost = !Number.isNaN(fromDevpost) && fromDevpost > deadline;
  const judgingEnd = useDevpost ? fromDevpost : deadline + DEFAULT_JUDGING_HOURS * 3600 * 1000;
  const iso = (ms: number) => new Date(ms).toISOString();
  return { start: iso(start), startConfirmed, deadline: iso(deadline), judgingEnd: iso(judgingEnd), judgingFromDevpost: useDevpost };
}

app.use("/api/*", identify);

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

  // Checks run before signing in move to the account, so they show up on every device.
  const visitor = await readVisitor(c);
  if (visitor) {
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE OR IGNORE checks SET owner = ? WHERE owner = ?").bind(accountOwner(profile.sub), visitorOwner(visitor)),
      c.env.DB.prepare("DELETE FROM checks WHERE owner = ?").bind(visitorOwner(visitor)),
    ]);
  }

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

// ---------- Pages ----------

// Open to everyone. Signed-in people see their name and a sign-out button; everyone else an optional sign-in.
app.get("/dashboard", async (c) => {
  const linkedinId = await readSession(c);
  const user = linkedinId ? await getUser(c, linkedinId) : null;

  const shell = await c.env.ASSETS.fetch(new Request(new URL("/dashboard-shell", c.req.url)));
  const page = new HTMLRewriter()
    .on("body", {
      element(el) {
        el.setAttribute("data-signed-in", user ? "true" : "false");
      },
    })
    .on("#user-name", {
      element(el) {
        if (user) el.setInnerContent(user.full_name || user.email || "there");
      },
    })
    .transform(shell);

  return new Response(page.body, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
});

// ---------- Checks ----------

// The public Turnstile site key, so the same pages work locally (test key) and in production.
app.get("/api/config", (c) => c.json({ turnstile_site_key: c.env.TURNSTILE_SITE_KEY }));

app.get("/api/checks", async (c) => {
  const owner = c.get("owner");
  if (!owner) return c.json([]);
  const { results } = await c.env.DB.prepare(
    "SELECT id, hackathon, created_at FROM checks WHERE owner = ? ORDER BY created_at DESC",
  )
    .bind(owner)
    .all<{ id: string; hackathon: string; created_at: string }>();
  return c.json(results.map((k) => ({ id: k.id, devpost_link: k.hackathon, name: hackathonName(k.hackathon), created_at: k.created_at })));
});

// Start a check (or reopen yours, if you already checked this hackathon). Starting one needs Turnstile,
// and a hackathon nobody has checked yet (a fresh scrape) counts against a per-IP daily limit.
app.post("/api/checks", async (c) => {
  const body = await readJson(c);
  const link = cleanDevpostLink(body?.devpost_link);
  if (!link) return c.json({ error: "Please paste a hackathon's Devpost link, like https://yourhackathon.devpost.com" }, 400);

  const db = c.env.DB;
  const owner = c.get("owner");
  if (owner) {
    const existing = await db.prepare("SELECT id FROM checks WHERE owner = ? AND hackathon = ?").bind(owner, link).first<{ id: string }>();
    if (existing) return c.json({ id: existing.id });
  }

  if (!(await turnstileOk(c, body?.turnstile_token))) {
    return c.json({ error: "Couldn't confirm you're human. Please try again.", turnstile: true }, 403);
  }

  const cached = await db.prepare("SELECT 1 AS found FROM devpost_hackathons WHERE devpost_link = ?").bind(link).first();
  if (!cached) {
    const key = `new_hackathon:${await ipKey(c)}`;
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const recent = await db.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE key = ? AND created_at > ?").bind(key, dayAgo).first<{ n: number }>();
    if ((recent?.n ?? 0) >= NEW_HACKATHONS_PER_IP_PER_DAY) {
      return c.json({ error: `You can check up to ${NEW_HACKATHONS_PER_IP_PER_DAY} new hackathons a day. Please try again tomorrow.` }, 429);
    }
    // Catch typos before saving anything: a hackathon that doesn't exist has no Devpost page.
    const page = await fetch(link, { headers: HEADERS });
    await page.body?.cancel();
    if (page.status === 404) return c.json({ error: "There's no hackathon at that Devpost link. Please check it and try again." }, 404);

    await db.batch([
      db.prepare("DELETE FROM rate_events WHERE created_at < ?").bind(dayAgo),
      db.prepare("INSERT INTO rate_events (key, created_at) VALUES (?, ?)").bind(key, now()),
      db.prepare("INSERT OR IGNORE INTO devpost_hackathons (devpost_link) VALUES (?)").bind(link),
    ]);
  }

  // RETURNING gives back the row even when a double-submit already created it.
  const check = await db
    .prepare(
      `INSERT INTO checks (id, owner, hackathon) VALUES (?, ?, ?)
       ON CONFLICT (owner, hackathon) DO UPDATE SET owner = excluded.owner RETURNING id`,
    )
    .bind(crypto.randomUUID(), await ensureOwner(c), link)
    .first<{ id: string }>();
  return c.json({ id: check!.id }, 201);
});

app.get("/api/checks/:id", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);

  const dates = parseJsonArray(k.datesandtimes);
  const window = hackathonWindow(k);
  const report = await loadReport(c.env.DB, k.devpost_link, window && { start: window.start, deadline: window.deadline }, k.max_team_size);
  const codeRun = await latestRun(c.env.DB, k.devpost_link);
  const { results: reviews } = await c.env.DB.prepare("SELECT project_link, finding, answer FROM reviews WHERE check_id = ?")
    .bind(k.id)
    .all<{ project_link: string; finding: string; answer: string }>();
  const nextRefresh = k.last_scraped_at ? Date.parse(k.last_scraped_at) + REFRESH_COOLDOWN_MINUTES * 60 * 1000 : 0;
  return c.json({
    id: k.id,
    name: hackathonName(k.devpost_link),
    devpost_link: k.devpost_link,
    project_count: report.projects.length,
    last_scraped_at: k.last_scraped_at,
    refresh_available_at: nextRefresh > Date.now() ? new Date(nextRefresh).toISOString() : null,
    datesandtimes: dates.length === 2 ? dates : null,
    hacking_start: window?.start ?? null,
    hacking_start_confirmed: window?.startConfirmed ?? false,
    judging_end: window?.judgingEnd ?? null,
    judging_from_devpost: window?.judgingFromDevpost ?? false,
    code_run: publicRun(codeRun),
    max_team_size: k.max_team_size,
    reviews,
    ...report,
  });
});

// "Was this disclosed?": the judge's answer for one finding, kept with their check only. answer null clears it.
app.put("/api/checks/:id/reviews", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const body = await readJson(c);
  const projectLink = body?.project_link;
  const finding = body?.finding;
  const answer = body?.answer ?? null;
  if (typeof projectLink !== "string" || typeof finding !== "string" || projectLink.length > 500 || finding.length > 500) {
    return c.json({ error: "Which finding?" }, 400);
  }
  if (answer !== null && answer !== "yes" && answer !== "no") return c.json({ error: "The answer is yes or no." }, 400);
  const project = await c.env.DB.prepare("SELECT 1 AS found FROM projects WHERE hackathon = ? AND project_link = ?")
    .bind(k.devpost_link, projectLink)
    .first();
  if (!project) return c.json({ error: "That project isn't in this hackathon." }, 404);
  if (answer === null) {
    await c.env.DB.prepare("DELETE FROM reviews WHERE check_id = ? AND project_link = ? AND finding = ?").bind(k.id, projectLink, finding).run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO reviews (check_id, project_link, finding, answer, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (check_id, project_link, finding) DO UPDATE SET answer = excluded.answer, updated_at = excluded.updated_at`,
    )
      .bind(k.id, projectLink, finding, answer, now())
      .run();
  }
  return c.json({ answer });
});

app.delete("/api/checks/:id", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  await c.env.DB.prepare("DELETE FROM checks WHERE id = ? AND owner = ?").bind(k.id, c.get("owner")).run();
  return c.json({ deleted: true });
});

// When hacking began, for this check only. Nothing re-runs: the report compares each repo's first commit with it.
app.post("/api/checks/:id/start", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const body = await readJson(c);

  const start = Date.parse(String(body?.hacking_start));
  const window = hackathonWindow(k);
  if (Number.isNaN(start)) return c.json({ error: "Please enter a valid date and time." }, 400);
  if (!window) return c.json({ error: "Refresh the hackathon data first, so we know the submission deadline." }, 400);
  const deadline = Date.parse(window.deadline);
  if (start >= deadline) return c.json({ error: "Hacking has to start before the submission deadline." }, 400);
  if (deadline - start > 30 * 24 * 3600 * 1000) return c.json({ error: "That is more than 30 days before the deadline." }, 400);

  await c.env.DB.prepare("UPDATE checks SET hacking_start = ? WHERE id = ?").bind(new Date(start).toISOString(), k.id).run();
  return c.json({ hacking_start: new Date(start).toISOString() });
});

// The most people a team may have, for this check only (Devpost doesn't say). null clears it.
app.post("/api/checks/:id/team-size", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const body = await readJson(c);
  const raw = body?.max_team_size;
  const size = raw === null || raw === "" ? null : Number(raw);
  if (size !== null && (!Number.isInteger(size) || size < 1 || size > 50)) return c.json({ error: "Please enter a whole number from 1 to 50." }, 400);
  await c.env.DB.prepare("UPDATE checks SET max_team_size = ? WHERE id = ?").bind(size, k.id).run();
  return c.json({ max_team_size: size });
});

// ---------- Refreshing a hackathon: three steps, the last two in batches ----------
// The work is shared: every check of a hackathon reads the same projects, so any owner can move it along.
// Steps 2 and 3 pick up whatever projects still need work, so the page just calls them until `done`.

// Step 1: dates + every project link. Resets the later steps. At most once per cooldown per hackathon.
app.post("/api/checks/:id/refresh", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const link = k.devpost_link;

  if (k.last_scraped_at) {
    const minutes = Math.ceil((Date.parse(k.last_scraped_at) + REFRESH_COOLDOWN_MINUTES * 60 * 1000 - Date.now()) / 60000);
    if (minutes > 0) {
      return c.json({ error: `This hackathon was refreshed recently. You can refresh it again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, cooldown: true }, 429);
    }
  }

  const { submissions: dates, judging } = await scrapeDates(link);
  const judgingEnd = judging.length > 0 ? judging[judging.length - 1] : null;
  const { projects, truncated } = await scrapeProjects(link, FETCH_BUDGET - 1);
  // Devpost being down or changing its markup must not wipe the last good results.
  if (projects.length === 0) {
    return c.json({ error: "Could not read any projects from Devpost right now. Existing results were kept." }, 502);
  }

  await c.env.DB.prepare("UPDATE devpost_hackathons SET datesandtimes = ?, judging_end = ?, last_scraped_at = ? WHERE devpost_link = ?")
    .bind(JSON.stringify(dates), judgingEnd, now(), link)
    .run();
  await saveGallery(c.env.DB, link, projects);

  return c.json({
    message: `Found ${projects.length} projects${truncated ? " (gallery too large, stopped early)" : ""}.`,
    project_count: projects.length,
    dates_found: dates.length === 2,
    judging_found: judgingEnd !== null,
  });
});

// Step 2: each project page not read yet: its GitHub link, and its title, tagline, team and demo video for step 4.
app.post("/api/checks/:id/github", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const link = k.devpost_link;

  const batch = await projectsNeedingPage(c.env.DB, link, PROJECT_PAGES_PER_BATCH);
  // Gently: Devpost starts refusing pages after a burst of requests.
  const pages = await mapPool(batch, 2, (p) => readProjectPage(p.project_link));
  // Pages Devpost refused (null) stay unread, so the next call tries them again.
  await saveProjectPages(c.env.DB, batch.flatMap((p, i) => (pages[i] ? [{ id: p.id, page: pages[i]! }] : [])));

  const counts = await progress(c.env.DB, link);
  const result = { next: counts.pages_read, total: counts.projects, repos: counts.repos, done: counts.pages_read >= counts.projects };
  if (!pages.includes(null)) return c.json(result);
  // Devpost is pushing back. 503 with retry tells the page to wait and call again.
  return c.json({ ...result, retry: true, error: "Devpost is rate limiting us, waiting before trying again." }, 503);
});

// Step 3: repo signals for each repo not checked yet, REPOS_PER_BATCH at a time (see github.ts): when GitHub says
// it was created, its first commit, fork / template, huge early commits, and commits between the deadline and the
// end of judging. Saved as projects.first_commit_at / repo_created_at (compared with each check's start when the
// report loads) and findings.
app.post("/api/checks/:id/history", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const link = k.devpost_link;

  const window = hackathonWindow(k);
  if (!window) {
    return c.json({ error: "Hackathon start and end dates are missing. Refresh the hackathon data first." }, 400);
  }

  const batch = await projectsNeedingRepoCheck(c.env.DB, link, REPOS_PER_BATCH);
  const signals = await repoSignals(batch.map((p) => p.github_link), c.env.GITHUB_API_TOKEN, window);
  await saveRepoSignals(c.env.DB, batch.map((p, i) => ({ id: p.id, signals: signals[i] })), window);

  const counts = await progress(c.env.DB, link);
  const result = { next: counts.repos_checked, total: counts.repos, done: counts.repos_checked >= counts.repos };
  if (!signals.includes(null)) return c.json(result);
  // GitHub didn't answer for some repos. 503 with retry tells the page to wait and call again.
  return c.json({ ...result, retry: true, error: "GitHub is busy, waiting before trying again." }, 503);
});

// Step 4: team members' older Devpost projects. First every member's portfolio (cached for everyone, see
// devpost_users), then each project is compared with its members' older projects (see team.ts).
const PROFILES_PER_BATCH = 8;
// 25 measured 12-30 ms of CPU with GitHub repos to compare, 15 measured 8-18 ms (free Workers allow 10 ms).
const TEAM_PROJECTS_PER_BATCH = 10;
const OLDER_PAGES_PER_BATCH = 15;
// HEAD requests for screenshots' etags; with the older pages this stays under FETCH_BUDGET.
const PHOTO_HEADS_PER_BATCH = 24;
const GITHUB_QUERIES_PER_BATCH = 2;

app.post("/api/checks/:id/team", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const db = c.env.DB;
  const link = k.devpost_link;

  // progressed: this call got something done, even if it finished no project (it only opened older pages).
  const answer = async (refused: boolean, progressed: boolean, error = "Devpost is rate limiting us, waiting before trying again.") => {
    const t = await teamProgress(db, link);
    const result = {
      next: t.members_fetched + t.accounts_fetched + t.projects_checked,
      total: t.members + t.accounts + t.projects,
      phase: t.members_fetched < t.members ? "profiles" : t.accounts_fetched < t.accounts ? "github" : "compare",
      progressed,
      done: t.members_fetched >= t.members && t.accounts_fetched >= t.accounts && t.projects_checked >= t.projects,
    };
    if (!refused) return c.json(result);
    return c.json({ ...result, retry: true, error }, 503);
  };

  // Portfolios first, gently, like project pages.
  const usernames = await membersNeedingProfiles(db, link, PROFILES_PER_BATCH);
  if (usernames.length > 0) {
    // One at a time: Devpost refuses portfolios sooner than project pages.
    const profiles = await mapPool(usernames, 1, (u) => readProfile(u));
    await saveProfiles(db, usernames.flatMap((username, i) => (profiles[i] ? [{ username, profile: profiles[i]! }] : [])));
    return answer(profiles.includes(null), profiles.some((p) => p !== null));
  }

  // Then the GitHub accounts those profiles link to: their own repos, a few accounts per GraphQL query.
  const logins = await accountsNeedingRepos(db, link, ACCOUNTS_PER_QUERY * GITHUB_QUERIES_PER_BATCH);
  if (logins.length > 0) {
    const groups = Array.from({ length: Math.ceil(logins.length / ACCOUNTS_PER_QUERY) }, (_, i) =>
      logins.slice(i * ACCOUNTS_PER_QUERY, (i + 1) * ACCOUNTS_PER_QUERY),
    );
    const answers = (await mapPool(groups, 2, (g) => accountRepos(g, c.env.GITHUB_API_TOKEN))).flat();
    await saveAccountRepos(db, logins.map((login, i) => ({ login, repos: answers[i] })));
    const failed = answers.includes(null);
    return answer(failed, !failed || answers.some((a) => a !== null), failed ? "GitHub didn't answer, waiting before trying again." : undefined);
  }

  const batch = await projectsNeedingTeamCheck(db, link, TEAM_PROJECTS_PER_BATCH);
  if (batch.length === 0) return answer(false, false);
  const teamUsernames = [...new Set(batch.flatMap((p) => p.members))];
  const profiles = await loadProfiles(db, teamUsernames);
  const memberRepos = await loadMemberRepos(db, teamUsernames);

  // Older projects whose name or tagline matched get opened (once, shared), to compare repo, video and screenshots.
  // Ones opened before screenshots were kept (photos null) are opened again.
  const candidates = batch.map((p) => olderProjectFindings(p, profiles, new Map()).map((f) => f.url));
  const wanted = [...new Set(candidates.flat())];
  const known = await loadSoftware(db, wanted);
  const isKnown = (u: string) => known.get(u)?.photos != null;
  const toOpen = wanted.filter((u) => !isKnown(u)).slice(0, OLDER_PAGES_PER_BATCH);
  const opened = await mapPool(toOpen, 2, (u) => readProjectPage(u));
  const fresh = toOpen.flatMap((url, i) => {
    const page = opened[i];
    if (!page) return [];
    return [{ url, github_link: page.github === NO_GITHUB ? null : page.github, video_id: page.videoId, event: page.event, event_url: page.eventUrl, photos: page.photos }];
  });
  await saveSoftware(db, fresh);
  for (const f of fresh) known.set(f.url, f);

  // Then the screenshots of a project and its opened older projects, by etag (a HEAD each, cached for everyone).
  const pagesKnown = batch.filter((_, i) => candidates[i].every(isKnown));
  const photos = [...new Set(pagesKnown.flatMap((p) => photosToCompare(p, candidates[batch.indexOf(p)], known)))];
  const etags = await loadPhotoEtags(db, photos);
  const toHead = photos.filter((u) => !etags.has(u)).slice(0, PHOTO_HEADS_PER_BATCH);
  const heads = await mapPool(toHead, 6, (u) => photoEtag(u));
  const read = toHead.flatMap((url, i) => (heads[i] === null ? [] : [{ url, etag: heads[i]! }]));
  await savePhotoEtags(db, read);
  for (const r of read) etags.set(r.url, r.etag);

  // Only projects whose older pages and screenshots are all known are finished in this batch; the rest wait for the next call.
  const ready = pagesKnown.filter((p) => photosToCompare(p, candidates[batch.indexOf(p)], known).every((u) => etags.has(u)));
  await saveTeamFindings(
    db,
    ready.map((p) => ({
      id: p.id,
      findings: [
        ...olderProjectFindings(p, profiles, known, etags).map((f) => ({ kind: "older_devpost_project", strength: f.strength, details: f.details })),
        ...olderRepoFindings(p, memberRepos),
      ],
    })),
  );
  const refused = opened.includes(null) || heads.includes(null);
  const why = opened.includes(null) ? undefined : "Devpost's image server didn't answer, waiting before trying again.";
  return answer(refused, fresh.length > 0 || read.length > 0 || ready.length > 0, why);
});

// Step 5: code comparison, in a GitHub Actions job (see similarity.ts). One run per hackathon, shared.
const NEW_RUN_AFTER_FAILURE_MINUTES = 10;

app.get("/api/checks/:id/similarity", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  return c.json({ run: publicRun(await latestRun(c.env.DB, k.devpost_link)) });
});

app.post("/api/checks/:id/similarity", async (c) => {
  const k = await getCheck(c);
  if (!k) return notFound(c);
  const db = c.env.DB;
  const window = hackathonWindow(k);
  if (!window) return c.json({ error: "The hackathon's dates aren't known yet." }, 409);
  const unfinished = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM projects WHERE hackathon = ?
       AND (page_read_at IS NULL OR team_checked_at IS NULL OR team_checked_at < page_read_at)`,
    )
    .bind(k.devpost_link)
    .first<{ n: number }>();
  if (unfinished && unfinished.n > 0) return c.json({ error: "Finish reading the projects and teams first." }, 409);

  // Reuse a run that's going, or one that finished after the gallery was last read (for a day).
  const last = await latestRun(db, k.devpost_link);
  if (last) {
    const age = Date.now() - Date.parse(last.created_at);
    if (last.status === "queued" || last.status === "running") return c.json({ run: publicRun(last) });
    if (last.status === "done" && last.finished_at && (!k.last_scraped_at || last.finished_at > k.last_scraped_at) && age < RUN_REUSE_HOURS * 3600_000) {
      return c.json({ run: publicRun(last) });
    }
    if (last.status === "failed" && age < NEW_RUN_AFTER_FAILURE_MINUTES * 60_000) {
      return c.json({ run: publicRun(last), error: `The last comparison failed. It can be tried again ${NEW_RUN_AFTER_FAILURE_MINUTES} minutes after it started.` }, 429);
    }
  }

  const snapshot = new Date(Date.parse(window.start) - MARGIN_DAYS * 86_400_000).toISOString();
  const id = await createRun(db, k.devpost_link, snapshot);
  const origin = new URL(c.req.url).origin;
  if (c.env.GITHUB_ACTIONS_TOKEN) {
    const error = await dispatch(c.env.GITHUB_ACTIONS_TOKEN, id, origin);
    if (error) await failRun(db, id, error);
  } else if (new URL(origin).hostname !== "localhost") {
    // Only local dev waits for a job started by hand; a deployed site without the token would wait forever.
    await failRun(db, id, "Code comparison isn't set up on this site yet.");
  }
  return c.json({ run: publicRun(await latestRun(db, k.devpost_link)) });
});

// The job's own endpoints. Signed with the shared secret, for a run that's still going.
async function jobRun(c: Context<AppEnv>, body: string): Promise<Run | null> {
  const id = c.req.param("run") ?? "";
  if (!(await signatureOk(c.env.SIMILARITY_JOB_SECRET ?? "", id, c.req.header("X-HV-Signature"), body))) return null;
  const run = await c.env.DB.prepare("SELECT * FROM similarity_runs WHERE id = ?").bind(id).first<Run>();
  return run && (run.status === "queued" || run.status === "running") ? run : null;
}

app.get("/api/jobs/similarity/:run", async (c) => {
  const run = await jobRun(c, "");
  if (!run) return c.json({ error: "No such run." }, 403);
  const work = await workList(c.env.DB, run);
  const repos = new Set(work.projects.flatMap((p) => [p.key, ...p.older.map((o) => o.key)]).filter(Boolean)).size;
  await c.env.DB.prepare("UPDATE similarity_runs SET status = 'running', total = ?, updated_at = ? WHERE id = ?").bind(repos, now(), run.id).run();
  return c.json(work);
});

app.post("/api/jobs/similarity/:run/progress", async (c) => {
  const body = await c.req.text();
  const run = await jobRun(c, body);
  if (!run) return c.json({ error: "No such run." }, 403);
  const { done, total } = JSON.parse(body) as { done?: number; total?: number };
  await c.env.DB.prepare("UPDATE similarity_runs SET status = 'running', done = ?, total = ?, updated_at = ? WHERE id = ?")
    .bind(Number(done) || 0, Number(total) || run.total, now(), run.id)
    .run();
  return c.json({ ok: true });
});

app.post("/api/jobs/similarity/:run/results", async (c) => {
  const body = await c.req.text();
  const run = await jobRun(c, body);
  if (!run) return c.json({ error: "No such run." }, 403);
  const { findings, stats } = JSON.parse(body) as { findings?: unknown; stats?: unknown };
  const saved = await saveResults(c.env.DB, run, findings, stats);
  return c.json({ saved });
});

app.post("/api/jobs/similarity/:run/failed", async (c) => {
  const body = await c.req.text();
  const run = await jobRun(c, body);
  if (!run) return c.json({ error: "No such run." }, 403);
  const { error } = JSON.parse(body) as { error?: string };
  await failRun(c.env.DB, run.id, `The comparison failed: ${String(error ?? "unknown error")}`);
  return c.json({ ok: true });
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Something went wrong on our end, please try again." }, 500);
});

export default app;
