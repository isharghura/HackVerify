// Compares each project's code with its team's older repos and with the other projects of the hackathon.
//
// docs: [{ key: "owner/repo", owner, commit, commit_date, files: [{ path, fps: [{ hash, line }] }] }]
// projects: [{ id, key (its repo's doc, or null), members: [devpost usernames], older: [{ key, source, ...about }] }]
//
// A fingerprint found in the code of BOILERPLATE_OWNERS or more different GitHub owners is common code (framework
// starters, tutorials, generated files) and never counts, which is how a fresh create-react-app doesn't match.

export const BOILERPLATE_OWNERS = 4;
// Code in this many of the hackathon's projects was handed out at the event (sponsor samples, workshop code).
export const EVENT_SHARED_PROJECTS = 3;
// Matches within this many lines of each other, in step in both files, are one block.
const GAP = 4;
// A block counts with at least this many fingerprints spanning this many lines; scattered fragments don't.
const BLOCK_FPS = 3;
const BLOCK_LINES = 5;
// What gets reported: lines of the project's code found in the other repo, and its longest block.
const REPORT_LINES = 60;
const REPORT_LONGEST = 15;
const STRONG_LINES = 300;
const STRONG_SHARE = 0.25;
const STRONG_SHARE_LINES = 200;
const PROJECT_REPORT_LINES = 100;
const PROJECT_REPORT_LONGEST = 20;
const MAX_FILES = 5;
const MAX_RANGES = 3;

export function compare(docs, projects) {
  const byKey = new Map(docs.map((d, i) => [d.key.toLowerCase(), i]));

  // Owners per fingerprint: a string for one owner, a Set once there are several.
  const owners = new Map();
  docs.forEach((doc) => {
    const owner = doc.owner.toLowerCase();
    for (const file of doc.files) {
      for (const { hash } of file.fps) {
        const seen = owners.get(hash);
        if (seen === undefined) owners.set(hash, owner);
        else if (typeof seen === "string") {
          if (seen !== owner) owners.set(hash, new Set([seen, owner]));
        } else seen.add(owner);
      }
    }
  });
  // Projects of this hackathon per fingerprint.
  const projectDocs = new Set(projects.filter((p) => p.key).map((p) => byKey.get(p.key.toLowerCase())).filter((d) => d !== undefined));
  const inProjects = new Map();
  for (const d of projectDocs) {
    const seen = new Set();
    for (const file of docs[d].files) for (const { hash } of file.fps) seen.add(hash);
    for (const hash of seen) inProjects.set(hash, (inProjects.get(hash) ?? 0) + 1);
  }
  const common = (hash) => {
    const seen = owners.get(hash);
    if (typeof seen !== "string" && seen.size >= BOILERPLATE_OWNERS) return true;
    return (inProjects.get(hash) ?? 0) >= EVENT_SHARED_PROJECTS;
  };

  // Where each fingerprint occurs: flat [doc, file, line] triples.
  const postings = new Map();
  docs.forEach((doc, d) => {
    doc.files.forEach((file, f) => {
      for (const { hash, line } of file.fps) {
        if (common(hash)) continue;
        let list = postings.get(hash);
        if (!list) postings.set(hash, (list = []));
        list.push(d, f, line);
      }
    });
  });

  const membersOf = new Map(projects.map((p) => [p.id, new Set(p.members)]));
  const projectByDoc = new Map(projects.filter((p) => p.key).map((p) => [byKey.get(p.key.toLowerCase()), p]));
  const findings = [];

  for (const p of projects) {
    const d0 = p.key ? byKey.get(p.key.toLowerCase()) : undefined;
    if (d0 === undefined) continue;
    const doc = docs[d0];
    // Who this project is compared with: its team's older repos, and projects by other teams.
    const targets = new Map();
    for (const o of p.older) {
      const d = byKey.get(o.key.toLowerCase());
      if (d !== undefined && d !== d0) targets.set(d, { type: "older", about: o });
    }
    for (const [d, q] of projectByDoc) {
      if (d === d0 || targets.has(d)) continue;
      if (q.members.some((m) => membersOf.get(p.id).has(m))) continue;
      targets.set(d, { type: "project", about: q });
    }
    if (targets.size === 0) continue;

    let total = 0;
    // target doc -> { count, pairs: [[pFile, pLine, tFile, tLine]] }
    const hits = new Map();
    doc.files.forEach((file, f) => {
      for (const { hash, line } of file.fps) {
        if (common(hash)) continue;
        total++;
        const list = postings.get(hash);
        const counted = new Set();
        for (let j = 0; j < list.length; j += 3) {
          const d = list[j];
          if (!targets.has(d)) continue;
          let h = hits.get(d);
          if (!h) hits.set(d, (h = { count: 0, pairs: [] }));
          if (!counted.has(d)) {
            h.count++;
            counted.add(d);
          }
          h.pairs.push([f, line, list[j + 1], list[j + 2]]);
        }
      }
    });

    for (const [d, h] of hits) {
      const evidence = blocks(doc, docs[d], h.pairs);
      const share = total ? h.count / total : 0;
      const target = targets.get(d);
      const other = docs[d];
      const base = {
        repo: other.key,
        commit: other.commit,
        commit_date: other.commit_date,
        project_commit: doc.commit,
        project_repo: doc.key,
        lines: evidence.lines,
        share: Math.round(share * 1000) / 1000,
        files: evidence.files,
      };
      if (target.type === "older") {
        if (evidence.lines < REPORT_LINES || evidence.longest < REPORT_LONGEST) continue;
        const strong = evidence.lines >= STRONG_LINES || (share >= STRONG_SHARE && evidence.lines >= STRONG_SHARE_LINES);
        findings.push({ project_id: p.id, kind: "code_match_older", strength: strong ? "strong" : "medium", details: { ...base, ...target.about } });
      } else {
        if (evidence.lines < PROJECT_REPORT_LINES || evidence.longest < PROJECT_REPORT_LONGEST) continue;
        findings.push({
          project_id: p.id,
          kind: "code_shared_project",
          strength: "medium",
          details: { ...base, other_project_id: target.about.id },
        });
      }
    }
  }
  return findings;
}

// Matches as blocks: runs of fingerprints close together in the project's file AND in step in the other file
// (copied code keeps its order). Returns the lines covered, the longest block, and the files with most lines.
function blocks(doc, other, pairs) {
  // (project file, other file) -> pairs
  const groups = new Map();
  for (const pair of pairs) {
    const k = `${pair[0]} ${pair[2]}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(pair);
  }
  // project file -> { ranges: [[a, b]], byOther: Map(other file -> [[a, b, ta, tb]]) }
  const perFile = new Map();
  let longest = 0;
  for (const g of groups.values()) {
    g.sort((x, y) => x[1] - y[1] || x[3] - y[3]);
    let cur = null;
    const found = [];
    for (const [f, line, tf, tline] of g) {
      if (cur && line === cur.lastP) continue; // one partner per line: the first that continues the block
      const continues = cur && line - cur.lastP <= GAP && tline >= cur.lastT && tline - cur.lastT <= line - cur.lastP + GAP;
      if (continues) {
        cur.lastP = line;
        cur.lastT = tline;
        cur.n++;
      } else {
        cur = { f, tf, firstP: line, lastP: line, firstT: tline, lastT: tline, n: 1 };
        found.push(cur);
      }
    }
    for (const b of found) {
      const span = b.lastP - b.firstP + 2;
      if (b.n < BLOCK_FPS || span < BLOCK_LINES) continue;
      longest = Math.max(longest, span);
      let e = perFile.get(b.f);
      if (!e) perFile.set(b.f, (e = { ranges: [], byOther: new Map() }));
      e.ranges.push([b.firstP, b.lastP + 1]);
      let o = e.byOther.get(b.tf);
      if (!o) e.byOther.set(b.tf, (o = []));
      o.push([b.firstP, b.lastP + 1, b.firstT, b.lastT + 1]);
    }
  }
  let lines = 0;
  const files = [];
  for (const [f, e] of perFile) {
    const ranges = union(e.ranges);
    const covered = ranges.reduce((n, [a, b]) => n + b - a + 1, 0);
    lines += covered;
    let best = null;
    for (const [tf, bl] of e.byOther) {
      const size = bl.reduce((n, [a, b]) => n + b - a + 1, 0);
      if (!best || size > best.size) best = { tf, bl, size };
    }
    const bySize = (x, y) => y[1] - y[0] - (x[1] - x[0]);
    const distinct = [...new Map(best.bl.map((r) => [r.join(" "), r])).values()];
    const top = distinct.sort(bySize).slice(0, MAX_RANGES);
    files.push({
      file: doc.files[f].path,
      lines: covered,
      ranges: top.map(([a, b]) => [a, b]),
      other_file: other.files[best.tf].path,
      other_ranges: top.map(([, , ta, tb]) => [ta, tb]),
    });
  }
  files.sort((a, b) => b.lines - a.lines);
  return { lines, longest, files: files.slice(0, MAX_FILES) };
}

// Overlapping or touching ranges merged.
function union(ranges) {
  const out = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
