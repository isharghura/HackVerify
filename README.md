# HackVerify

Catch hackathon projects that were built before the hackathon.

Live at https://hackverify.pages.dev, try it out!

## Overview
The cheater HackVerify is after takes an older project, copies it into a fresh repo, changes it slightly so it looks new, and submits it. HackVerify is being rebuilt to catch that (see the [Revamp milestone](https://github.com/isharghura/HackVerify/milestone/1)).

Today it does the first part: An organizer signs in with LinkedIn and submits their Devpost link. Once they are verified, HackVerify collects every project from the Devpost gallery, finds each project's GitHub repo and flags it if it has:
- commits from before hacking started (the organizer confirms the start time, since Devpost only knows when submissions opened), or
- commits between the submission deadline and the end of judging (from Devpost's judging dates, or 48 hours after the deadline if there are none).

Commits after judging are fine, people keep working on their projects.

Commit dates are easy to fake and honest teams often start a little early, so this check is a weak signal on its own. Everything HackVerify finds is a lead for the judges, not a verdict.

## Features
- Sign in with LinkedIn
- Organizers submit their Devpost link and hackathon website for verification
- Per hackathon dashboard: total projects, flagged projects with the reason for each, projects with no GitHub link
- One click refresh that rescrapes Devpost and rechecks every repo

## Coming next
- Open to anyone, no sign-in needed, results private to whoever ran the check
- Signals that are hard to fake: when GitHub says the repo was created, forks, huge first commits
- Team members' older Devpost projects and GitHub repos, compared with what they submitted
- Code similarity that survives renamed variables and rewritten comments
- A phone-friendly report with the proof for each finding

## Stack
- Cloudflare Pages for the site, Pages Functions (TypeScript, [Hono](https://hono.dev)) for the backend
- Cloudflare D1 (SQLite) for data
- LinkedIn OpenID Connect for sign-in
- GitHub REST API for commit history
- HTMLRewriter for scraping Devpost
- Plain HTML, CSS and JavaScript on the frontend

Everything runs on Cloudflare's free tier.

## Project layout
```
public/            static site (index, dashboard shell, legal pages, /static assets)
public/_routes.json  which paths run the backend; everything else is served as static files
functions/[[path]].ts  Pages entry point, hands requests to the Hono app
src/app.ts         all routes
src/scrape.ts      Devpost scraping and GitHub commit lookups
src/projects.ts    projects and findings in D1
src/session.ts     signed session cookie and OAuth state
migrations/        D1 schema
```

Free Workers may make 50 outside requests per call, so refreshing a hackathon runs in batches: the dashboard keeps calling `/get_all_github_links` and `/validate_commits` with a `start` index until the server answers `done`.

## Running locally
1. `npm install`
2. Create `.dev.vars` (git ignores it):
   ```
   LINKEDIN_CLIENT_ID=...
   LINKEDIN_CLIENT_SECRET=...
   GITHUB_API_TOKEN=...      # fine-grained, public repositories read-only
   SESSION_SECRET=...        # any long random string, e.g. openssl rand -hex 32
   ```
3. In the LinkedIn developer app, add `http://localhost:8788/auth/linkedin/callback` as a redirect URL.
4. `npm run db:migrate:local`
5. `npm run dev`, then open http://localhost:8788

Devpost may show a bot check to requests from a home connection, so scraping is best tested on the deployed site.

## Deploying
- Database changes: add a file to `migrations/`, then `npm run db:migrate:remote`.
- Secrets: `npx wrangler pages secret bulk .dev.vars --project-name hackverify`.
- Production redirect URL on LinkedIn: `https://hackverify.pages.dev/auth/linkedin/callback`.

## Approving an organizer
New submissions land in `interested_organizers` with status `pending`. To list them:
```
npx wrangler d1 execute hackverify --remote --command "SELECT id, name, email, devpost, website, status FROM interested_organizers"
```
To approve one (replace 1 with its id), which makes the hackathon show up on their dashboard:
```
npx wrangler d1 execute hackverify --remote --command "INSERT INTO devpost_hackathons (devpost_link, linkedin_id) SELECT devpost, linkedin_id FROM interested_organizers WHERE id = 1; UPDATE interested_organizers SET status = 'approved' WHERE id = 1"
```
