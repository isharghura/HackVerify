// When each project's code was written (#57): lines of code added per hour, from the repo's own history.
// Commit dates can be changed, so this shows judges the shape of the work, not proof. The site splits the hours
// into before hacking started, during the event and after the deadline, against each check's own dates.
import { CODE_EXTENSIONS, comparedFiles } from "./files.mjs";

// At most this many buckets go to the site (findings details are capped at 6000 bytes); past it, hours become days.
export const MAX_BUCKETS = 250;

// git log pathspecs for code files only, so only their blobs are read.
export const CODE_PATHSPECS = [...CODE_EXTENSIONS].map((ext) => `:(glob)**/*.${ext}`);

// `git log --no-merges --no-renames --format=@%at %ct --numstat` -> { commits, lines, hours: [[hour, lines], ...] }
// hour is unix hours (seconds / 3600), from the earlier of a commit's author and committer dates (a rebase keeps
// the author date of old work). headPaths: every file at the newest commit, so the same files count as in the
// comparison (generated app shells next to a Flutter or JS app don't).
export function codeHistory(log, headPaths) {
  const head = new Set(headPaths);
  const counted = new Set(comparedFiles(headPaths));
  const counts = (path) => (head.has(path) ? counted.has(path) : comparedFiles([path]).length > 0);
  const byHour = new Map();
  let commits = 0;
  let lines = 0;
  let hour = null;
  for (const line of log.split("\n")) {
    if (line.startsWith("@")) {
      const [author, committer] = line.slice(1).split(" ").map(Number);
      const when = Math.min(...[author, committer].filter((n) => Number.isFinite(n) && n > 0));
      hour = Number.isFinite(when) ? Math.floor(when / 3600) : null;
      if (hour !== null) commits++;
      continue;
    }
    const m = line.match(/^(\d+)\t\d+\t(.+)$/);
    if (!m || hour === null || !counts(m[2])) continue;
    const added = Number(m[1]);
    if (added === 0) continue;
    byHour.set(hour, (byHour.get(hour) ?? 0) + added);
    lines += added;
  }
  let hours = [...byHour].sort((a, b) => a[0] - b[0]);
  if (hours.length > MAX_BUCKETS) {
    const byDay = new Map();
    for (const [h, n] of hours) byDay.set(h - (h % 24), (byDay.get(h - (h % 24)) ?? 0) + n);
    hours = [...byDay].sort((a, b) => a[0] - b[0]);
    // A very long history: keep the newest days, and the older ones as one bucket at their start.
    if (hours.length > MAX_BUCKETS) {
      const old = hours.slice(0, hours.length - MAX_BUCKETS + 1);
      hours = [[old[0][0], old.reduce((n, [, x]) => n + x, 0)], ...hours.slice(-(MAX_BUCKETS - 1))];
    }
  }
  return { commits, lines, hours };
}
