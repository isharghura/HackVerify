import { repoFromGithubLink } from "./links";
import { HEADERS, mapPool } from "./scrape";

// Repo signals from GitHub. GraphQL reads many repos per request, which matters on free Workers
// (50 outside requests per call) and for the token (5,000 calls an hour, shared by everyone):
//   query 1: facts GitHub records itself (created, fork, template), commit count, commits during judging
//   query 2: the 3 oldest commits with their line counts
// Then REST, only for an early commit GraphQL says is big, to count its code files and skip the rest.

// A commit adding this many lines of code early on is usually older work pasted in.
export const LARGE_COMMIT_LINES = 2000;
// Repos per GraphQL query, and at most this many REST lookups per repo, so a batch stays within 2 + 5 * 2 requests.
// 10 per batch measured 9-39 ms of CPU on Cloudflare (free Workers allow 10 ms), mostly reading big commits.
export const REPOS_PER_BATCH = 5;
const LOOKUPS_PER_REPO = 2;
// Oldest commits looked at: a big paste often follows a small "Initial commit".
const EARLY_COMMITS = 3;
// Stop reading a commit's file list past this (its patches can be megabytes; the CPU budget is small).
const MAX_COMMIT_BYTES = 1_500_000;

export type LargeCommit = {
  sha: string;
  url: string;
  date: string;
  position: number; // 1 = the repo's first commit
  message: string;
  code_lines: number;
  code_files: number;
  at_least: boolean; // GitHub cut the file list short, so the real count is higher
};

export type RepoSignals =
  | {
      createdAt: string;
      fork: { parent: string; parentCreatedAt: string } | null;
      template: string | null;
      firstCommitAt: string | null;
      judgingCommits: boolean;
      largeCommit: LargeCommit | null;
    }
  | "unavailable" // deleted, private, or not a repo link
  | null; // GitHub didn't answer: try again later

type Commit = {
  oid: string;
  committedDate: string;
  authoredDate: string;
  additions: number;
  messageHeadline: string;
};

type Facts = {
  createdAt: string;
  isFork: boolean;
  parent: { nameWithOwner: string; createdAt: string } | null;
  templateRepository: { nameWithOwner: string } | null;
  defaultBranchRef: { target: { oid?: string; history?: { totalCount: number }; judging?: { totalCount: number } } } | null;
};

export async function graphql<T>(token: string, query: string, variables: Record<string, unknown>): Promise<Record<string, T | null> | null> {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...HEADERS, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    console.error("github graphql", res.status);
    await res.body?.cancel();
    return null;
  }
  // A missing repo is null in data with an error beside it; that's an answer, not a failure.
  const body = (await res.json()) as { data?: Record<string, T | null> };
  return body.data ?? null;
}

// The earlier of a commit's author and committer dates: a rebase keeps the author date of old work.
function commitDate(c: Commit): string {
  const dates = [Date.parse(c.authoredDate), Date.parse(c.committedDate)].filter((d) => !Number.isNaN(d));
  return new Date(Math.min(...dates)).toISOString();
}

// Only code counts toward a big commit: not lockfiles, dependencies, build output, minified or generated
// files, data or notebooks, so `npm install` or a dataset doesn't look like pasted work.
const CODE_EXTENSIONS = new Set(
  ("js jsx ts tsx mjs cjs vue svelte astro py java kt kts swift m mm c h cc cpp cxx hpp cs go rs rb php dart scala " +
    "lua r jl sh bash ps1 sql html htm css scss sass less ex exs erl hs ml clj sol gd glsl hlsl shader ino zig nim elm")
    .split(" "),
);
const SKIPPED_DIRS = new Set(
  ("node_modules vendor dist build out .next .nuxt .svelte-kit .output target venv .venv env __pycache__ site-packages pods " +
    ".gradle coverage .expo .dart_tool bower_components third_party thirdparty external generated temp obj")
    .split(" "),
);

export function isCodeFile(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  const name = parts[parts.length - 1];
  if (parts.slice(0, -1).some((dir) => SKIPPED_DIRS.has(dir))) return false;
  // Generated UI kits (shadcn/ui) drop thousands of lines into components/ui.
  if (parts.slice(0, -1).join("/").endsWith("components/ui")) return false;
  if (/\.(min|bundle|chunk)\.[a-z]+$/.test(name) || name.endsWith(".d.ts")) return false;
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return CODE_EXTENSIONS.has(ext);
}

// Lines of code a commit added, from REST's per-file list. Read as text and matched, not parsed:
// the patches it carries can be huge, and only names and counts are needed.
// (A quote inside a JSON string is escaped, so `"filename":"` only appears as a real key.)
const FILE_ENTRY = /"filename":"((?:[^"\\]|\\.)*)","status":"[a-z_]+","additions":(\d+)/g;

async function codeAdded(owner: string, repo: string, sha: string, token: string) {
  const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${sha}?per_page=300`, {
    headers: { ...HEADERS, Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    return null;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  let cut = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
    if (text.length > MAX_COMMIT_BYTES) {
      cut = true;
      await reader.cancel();
      break;
    }
  }
  let lines = 0;
  let files = 0;
  let entries = 0;
  for (const m of text.matchAll(FILE_ENTRY)) {
    entries++;
    let path: string;
    try {
      path = JSON.parse(`"${m[1]}"`);
    } catch {
      continue;
    }
    if (isCodeFile(path)) {
      lines += Number(m[2]);
      files++;
    }
  }
  // GitHub lists at most 300 files per page.
  return { lines, files, atLeast: cut || entries >= 300 };
}

// Signals for a batch of repos (at most REPOS_PER_BATCH), in the same order.
export async function repoSignals(
  githubLinks: string[],
  token: string,
  window: { deadline: string; judgingEnd: string },
): Promise<RepoSignals[]> {
  const repos = githubLinks.map((link) => repoFromGithubLink(link));
  const out: RepoSignals[] = repos.map((r) => (r ? null : "unavailable"));
  const asked = repos.flatMap((r, i) => (r ? [{ i, ...r }] : []));
  if (asked.length === 0) return out;

  // Query 1: facts, commit count, head, commits during judging.
  const vars: Record<string, unknown> = { since: window.deadline, until: window.judgingEnd };
  const fields = asked.map(({ i, owner, repo }) => {
    vars[`o${i}`] = owner;
    vars[`n${i}`] = repo;
    return `r${i}: repository(owner: $o${i}, name: $n${i}) {
      createdAt isFork
      parent { nameWithOwner createdAt }
      templateRepository { nameWithOwner }
      defaultBranchRef { target { ... on Commit {
        oid
        history(first: 1) { totalCount }
        judging: history(since: $since, until: $until, first: 1) { totalCount }
      } } }
    }`;
  });
  const params = asked.map(({ i }) => `$o${i}: String!, $n${i}: String!`).join(", ");
  const facts = await graphql<Facts>(token, `query(${params}, $since: GitTimestamp!, $until: GitTimestamp!) { ${fields.join("\n")} }`, vars);
  if (!facts) return out; // GitHub didn't answer: all stay null, so they're tried again

  // Query 2: the oldest commits of repos that have any. The cursor "<head> <n>" starts right after the n-th commit.
  const withCommits = asked.filter(({ i }) => (facts[`r${i}`]?.defaultBranchRef?.target.history?.totalCount ?? 0) > 0);
  let oldest: Record<string, { defaultBranchRef: { target: { history?: { nodes: Commit[] } } } | null } | null> | null = {};
  if (withCommits.length > 0) {
    const vars2: Record<string, unknown> = {};
    const fields2 = withCommits.map(({ i, owner, repo }) => {
      const target = facts[`r${i}`]!.defaultBranchRef!.target;
      const total = target.history!.totalCount;
      vars2[`o${i}`] = owner;
      vars2[`n${i}`] = repo;
      vars2[`c${i}`] = total > EARLY_COMMITS ? `${target.oid} ${total - EARLY_COMMITS - 1}` : null;
      return `r${i}: repository(owner: $o${i}, name: $n${i}) { defaultBranchRef { target { ... on Commit {
        history(first: ${EARLY_COMMITS}, after: $c${i}) { nodes { oid committedDate authoredDate additions messageHeadline } }
      } } } }`;
    });
    const params2 = withCommits.map(({ i }) => `$o${i}: String!, $n${i}: String!, $c${i}: String`).join(", ");
    oldest = await graphql(token, `query(${params2}) { ${fields2.join("\n")} }`, vars2);
    if (!oldest) return out;
  }

  // REST, only for early commits big enough to matter, biggest first. 4 repos at a time stays under Workers' 6 open connections.
  await mapPool(asked, 4, async ({ i, owner, repo }) => {
      const f = facts[`r${i}`];
      if (!f) {
        out[i] = "unavailable";
        return;
      }
      const commits = oldest?.[`r${i}`]?.defaultBranchRef?.target.history?.nodes ?? []; // newest first
      const firstCommitAt = commits.length ? commitDate(commits[commits.length - 1]) : null;
      let largeCommit: LargeCommit | null = null;
      const candidates = commits
        .map((c, k) => ({ c, position: commits.length - k }))
        .filter(({ c }) => c.additions >= LARGE_COMMIT_LINES)
        .sort((a, b) => b.c.additions - a.c.additions)
        .slice(0, LOOKUPS_PER_REPO);
      for (const { c, position } of candidates) {
        const added = await codeAdded(owner, repo, c.oid, token);
        if (added && added.lines >= LARGE_COMMIT_LINES) {
          largeCommit = {
            sha: c.oid,
            url: `https://github.com/${owner}/${repo}/commit/${c.oid}`,
            date: commitDate(c),
            position,
            message: c.messageHeadline.slice(0, 120),
            code_lines: added.lines,
            code_files: added.files,
            at_least: added.atLeast,
          };
          break;
        }
      }
      out[i] = {
        createdAt: f.createdAt,
        fork: f.isFork && f.parent ? { parent: f.parent.nameWithOwner, parentCreatedAt: f.parent.createdAt } : null,
        template: f.templateRepository?.nameWithOwner ?? null,
        firstCommitAt,
        judgingCommits: (f.defaultBranchRef?.target.judging?.totalCount ?? 0) > 0,
        largeCommit,
      };
  });
  return out;
}

// ---------- Team members' own repos ----------

export type OwnRepo = { name: string; description: string | null; created_at: string };
// A user's repos, or "missing" (no such user, or an organization), or null (GitHub didn't answer).
export type AccountRepos = OwnRepo[] | "missing" | null;

// Accounts per GraphQL query. Each returns at most 100 repos, so a query stays small.
export const ACCOUNTS_PER_QUERY = 10;

// Each account's own repos (not forks), newest first. Aliased like repoSignals, so one request covers many accounts.
export async function accountRepos(logins: string[], token: string): Promise<AccountRepos[]> {
  if (logins.length === 0) return [];
  const vars: Record<string, string> = {};
  const parts = logins.map((login, i) => {
    vars[`l${i}`] = login;
    return `u${i}: user(login: $l${i}) {
      repositories(first: 100, ownerAffiliations: OWNER, isFork: false, orderBy: {field: CREATED_AT, direction: DESC}) {
        nodes { name description createdAt }
      }
    }`;
  });
  const query = `query(${logins.map((_, i) => `$l${i}: String!`).join(", ")}) { ${parts.join("\n")} }`;
  type User = { repositories: { nodes: { name: string; description: string | null; createdAt: string }[] } };
  const data = await graphql<User>(token, query, vars);
  if (!data) return logins.map(() => null);
  return logins.map((_, i) => {
    const user = data[`u${i}`];
    if (!user) return "missing";
    return user.repositories.nodes.map((r) => ({
      name: r.name,
      description: r.description ? r.description.slice(0, 300) : null,
      created_at: r.createdAt,
    }));
  });
}
