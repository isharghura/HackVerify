# HackVerify

Catch hackathon projects that were built before the hackathon.

Live at https://hackverify.pages.dev, try it out!

![HackVerify's landing page: paste a Devpost link, and an example report ranking projects by what to look at first](docs/landing.png)

## Overview
The cheater HackVerify is after takes an older project, copies it into a fresh repo, changes it slightly so it looks new, and submits it. HackVerify is being rebuilt to catch that (see the [Revamp milestone](https://github.com/isharghura/HackVerify/milestone/1)).

Today it does the first part: anyone pastes a hackathon's Devpost link (no account needed), HackVerify collects every project from the Devpost gallery, finds each project's GitHub repo and flags it, with the proof, when:
- GitHub says the repo was created before hacking started (GitHub records this itself, so it can't be backdated),
- one of its first 3 commits adds 2,000+ lines of code at once (not counting lockfiles, dependencies, build output, data or generated UI kits; a size shared by 3+ projects in the hackathon is treated as a framework's starter),
- it's a fork (the parent's code and history come with it),
- its first commit is from before hacking started (you can set the real start time, since Devpost only knows when submissions opened),
- it has commits between the submission deadline and the end of judging (from Devpost's judging dates, or 48 hours after the deadline if there are none),
- a team member made an earlier Devpost project with the same name or a similar tagline (strong when it also has the same GitHub repo, demo video or screenshot file), or
- a team member's own GitHub account (linked from their Devpost profile) has a repo made at least 2 days before hacking started with the project's name or a description like its tagline (strong with both).

Then it compares the code itself (the step runs in GitHub Actions and usually takes a few minutes):
- a project's code matches a team member's older repo, as that repo was 2 days before hacking started, or the repo of their older Devpost project, even with names, comments and formatting changed, or
- two projects by different teams share code.

Code that many different people's repos share (framework starters, tutorials, generated files) never counts, so a fresh create-react-app matches nothing.

The same job reads each project's history for a timeline of when its code was written: lines of code added before hacking started, during the event and after the deadline (against each check's own dates). It's context for judges, not a flag, since commit dates can be changed.

It also checks the sponsor tech each project lists under "Built with" (for sponsor prizes): for each tag that names a known sponsor API or SDK (OpenAI, Gemini, MongoDB, Auth0, AWS, QNX and others, 40 in all, in `similarity/sdks.mjs`), whether the repo has its package as a dependency, imports it or calls its API address, with the file and line. And it loads each "Try it out" link other than GitHub to see if the demo is up; only public web addresses are loaded, never private or local ones.

Basic eligibility, per project: the repo is public, the demo links load, and the team is no bigger than the limit set on the check (Devpost doesn't say, so it's a setting).

Each finding has a strength (strong, medium or weak) for how much weight a judge should give it.

Commits after judging are fine, people keep working on their projects.

Commit dates are easy to fake and honest teams often start a little early, so this check is a weak signal on its own. Everything HackVerify finds is a lead for the judges, not a verdict.

## Features
- Paste a Devpost link and check it, no sign-in needed
- Checks are private to whoever ran them: tied to the browser, or to the account for people who sign in with LinkedIn (optional, keeps checks across devices)
- Hackathon data is shared behind the scenes, so many people checking the same hackathon cost one scrape
- Each check has its own hacking start time
- A phone-first report: how many projects were checked, have findings or have no repo, then the projects ranked by what to look at first
- Each project's evidence as cards, strongest first, with the proof: the matching code side by side (loaded from GitHub when opened), the matching repo or Devpost project, and the dates
- "Was this disclosed?" on each finding about older work; a finding marked as disclosed stops counting toward the project's rank (answers are private to the check)
- Search by project, team member, GitHub repo or sponsor tech (each result says whether the code shows it)
- A timeline of when each project's code was written
- Sponsor tech checks and an Eligibility list (no public repo, demo down, team over the size limit)
- One click refresh that rescrapes Devpost and rechecks every repo
- Abuse limits without accounts: Cloudflare Turnstile to start a check, 5 new hackathons per IP per day, one refresh per hackathon every 30 minutes

## Coming next
- Run on past hackathons and show organizers (#3)

## Stack
- Cloudflare Pages for the site, Pages Functions (TypeScript, [Hono](https://hono.dev)) for the backend
- Cloudflare D1 (SQLite) for data
- LinkedIn OpenID Connect for optional sign-in
- Cloudflare Turnstile to keep bots from starting checks
- GitHub GraphQL API for repos and team members' accounts, REST for big commits
- HTMLRewriter for scraping Devpost
- Plain HTML, CSS and JavaScript on the frontend, with the Geist fonts served from the site itself

Everything runs on Cloudflare's free tier.

## Project layout
```
public/            static site (landing page, dashboard shell, legal pages, /static assets: base.css holds the shared design tokens)
public/_routes.json  which paths run the backend; everything else is served as static files
functions/[[path]].ts  Pages entry point, hands requests to the Hono app
src/app.ts         all routes
src/scrape.ts      Devpost scraping
src/github.ts      repo signals from GitHub (GraphQL, batched)
src/devpost.ts     project pages and member portfolios
src/team.ts        team members' older projects compared with this one
src/projects.ts    projects, findings and reports in D1
src/similarity.ts  starts the code comparison job and takes its findings
similarity/        the code comparison job (plain Node, no dependencies): tokenize, fingerprint, compare, run
.github/workflows/similarity.yml  runs it in GitHub Actions
src/session.ts     signed session and visitor cookies, OAuth state
migrations/        D1 schema
```

A check (`checks` table) belongs to one owner: `li:<linkedin id>` when signed in, `v:<visitor id>` from a signed browser cookie when not. The hackathon's projects and findings are shared by every check of it.

Free Workers may make 50 outside requests per call, so refreshing a hackathon runs in batches: the dashboard calls `/api/checks/:id/refresh` once, then keeps calling `/api/checks/:id/github`, `/api/checks/:id/history` and `/api/checks/:id/team` until the server answers `done`. Each batch picks up whatever projects still need work. The repo step uses GitHub's GraphQL API to read 5 repos in two queries (`src/github.ts`), plus a REST call only for an early commit big enough to matter.

Screenshots are compared without downloading them: Devpost keeps each one on CloudFront (S3), whose ETag for these files is the MD5 of their bytes, so a HEAD request tells whether two projects show the very same image file. Only a project's matched older Devpost projects are compared this way, and each file's ETag is cached for everyone (`devpost_photos`).

### Code comparison
Free Workers get 10 ms of CPU per request, far too little to compare code, so `POST /api/checks/:id/similarity` starts the `Compare code` workflow through GitHub's API (`workflow_dispatch`, on the branch of the preview it came from, else `main`). The job (`similarity/run.mjs`) asks the site for the work, clones each repo with only its code files, and posts the findings back. Every request from the job is signed with HMAC-SHA256 over `<unix time>.<run id>.<body>` using `SIMILARITY_JOB_SECRET`. The job prints only counts, since a public repo's Actions logs are public.

Each project's repo is cloned with its files under 300 KB (`--filter=blob:limit=300k`), so `git log --numstat` over code files can count the lines each commit added without fetching blobs one at a time (`similarity/history.mjs`); older repos only need one commit, so they come without blobs.

How code is compared (`similarity/`): each file becomes a token stream with comments and whitespace gone and names, numbers and strings replaced by placeholders. Runs of 12 tokens are hashed, and winnowing (the method MOSS uses) keeps the smallest hash in each window of 6, so any shared stretch of 17 or more tokens is caught. A hash found in repos of 4 or more different owners is common code and ignored. Tests: `node --test similarity/test/*.test.mjs`.

## Running locally
1. `npm install`
2. Create `.dev.vars` (git ignores it):
   ```
   LINKEDIN_CLIENT_ID=...
   LINKEDIN_CLIENT_SECRET=...
   GITHUB_API_TOKEN=...      # fine-grained, public repositories read-only
   SESSION_SECRET=...        # any long random string, e.g. openssl rand -hex 32
   TURNSTILE_SITE_KEY=1x00000000000000000000AA              # Cloudflare's test keys, always pass
   TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
   SIMILARITY_JOB_SECRET=... # any long random string
   ```
   Without `GITHUB_ACTIONS_TOKEN` a code comparison waits for the job; run it by hand with `RUN_ID=<id> CALLBACK=http://localhost:8788 ALLOW_LOCAL=1 JOB_SECRET=<same secret> node similarity/run.mjs`.
3. Optional, for sign-in: in the LinkedIn developer app, add `http://localhost:8788/auth/linkedin/callback` as a redirect URL.
4. `npm run db:migrate:local`
5. `npm run dev`, then open http://localhost:8788

Devpost may show a bot check to requests from a home connection, so scraping is best tested on the deployed site.

## Deploying
- Pushing to `main` deploys to production through Cloudflare Pages.
- Database changes: add a file to `migrations/`, then `npm run db:migrate:remote`. Preview deployments use the same database, so keep migrations additive when a branch needs testing on its preview.
- Secrets, one at a time so the local Turnstile test keys never reach production: `npx wrangler pages secret put NAME --project-name hackverify` for `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `GITHUB_API_TOKEN`, `SESSION_SECRET` and `TURNSTILE_SECRET_KEY`. The Turnstile site key is public and lives in `wrangler.jsonc`.
- Code comparison needs two more secrets on Cloudflare: `GITHUB_ACTIONS_TOKEN` (fine-grained token for this repo only, permission Actions: read and write, so the site can start the workflow) and `SIMILARITY_JOB_SECRET`. The same `SIMILARITY_JOB_SECRET` goes in the repo's Actions secrets (`gh secret set SIMILARITY_JOB_SECRET`). The workflow file has to be on `main` before any branch can run it.
- The Turnstile widget (Cloudflare dashboard, Turnstile) must list `hackverify.pages.dev` as a hostname.
- Production redirect URL on LinkedIn: `https://hackverify.pages.dev/auth/linkedin/callback`.
