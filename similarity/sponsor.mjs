// Does a project use the sponsor tech it lists under "Built with"? (#57) For each listed tag that names known
// sponsor tech (sdks.mjs), where the code shows it: a dependency, an import, the API's address, or a file only it uses.
// Not finding it is context for a sponsor prize's judges, not a flag: a team can call an API from a no-code tool,
// or keep that part in another repo.
import { SDKS, tagKey } from "./sdks.mjs";

// Dependency files, fetched next to the code files (sparse checkout patterns) and recognized by name.
export const MANIFEST_PATTERNS = ["package.json", "requirements*.txt", "pyproject.toml", "Pipfile", "setup.py", "go.mod", "Cargo.toml",
  "Gemfile", "pom.xml", "build.gradle", "build.gradle.kts", "pubspec.yaml", "composer.json", "*.csproj", "platformio.ini", "Makefile", "*.mk", "CMakeLists.txt", ".cproject"];
// Build files: read for build patterns (QNX's compiler), never for dependencies.
const isBuildFile = (path) => /(^|\/)(Makefile|[\w.-]+\.mk|CMakeLists\.txt|\.cproject)$/i.test(path);
export const isManifest = (path) =>
  /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|setup\.py|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(\.kts)?|pubspec\.yaml|composer\.json|[\w.-]+\.csproj)$/i.test(path) || isBuildFile(path);

// Places shown per tag, and tags checked per project.
const MAX_FOUND = 3;
const MAX_TAGS = 20;

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

// The sponsor tech a project lists, once each, in the order listed.
export function listed(tags) {
  const out = [];
  for (const tag of tags ?? []) {
    const key = tagKey(tag);
    const sdk = SDKS.find((s) => s.tags.includes(key));
    if (sdk && !out.some((o) => o.sdk === sdk)) out.push({ tag: String(tag).slice(0, 60), sdk });
  }
  return out.slice(0, MAX_TAGS);
}

// A package name in a dependency file. A name ending in "/", "-" or "." is a prefix (@aws-sdk/, google-cloud-, Azure.).
function depPattern(dep) {
  const prefix = /[/.-]$/.test(dep);
  return new RegExp(`(^|[\\s"'=:,\\[(<>])${escape(dep)}${prefix ? "[\\w.@/-]+" : ""}(?=$|[\\s"'=:,<>~!;\\[\\]@)/^])`, "im");
}

// What a dependency file lists. package.json is read as JSON so its name and description don't count.
function dependencyText(path, text) {
  if (isBuildFile(path)) return "";
  if (!/(^|\/)package\.json$/i.test(path)) return text;
  try {
    const pkg = JSON.parse(text);
    return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
      .flatMap((k) => Object.keys(pkg[k] ?? {}).map((name) => `"${name}"`))
      .join("\n");
  } catch {
    return "";
  }
}

// An import of a module (or anything under it) in JS/TS or Python.
function importPattern(mod) {
  const prefix = mod.endsWith("/");
  const js = `(?:\\bfrom\\s*|\\brequire\\(\\s*|\\bimport\\(\\s*|\\bimport\\s+)['"]${escape(mod)}${prefix ? "[^'\"]+" : "(?:/[^'\"]*)?"}['"]`;
  const py = prefix ? null : `^[ \\t]*(?:from|import)[ \\t]+${escape(mod)}(?=[ \\t.,]|$)`;
  // google.genai is also "from google import genai".
  const dot = mod.lastIndexOf(".");
  const pyFrom = prefix || dot < 1 ? null
    : `^[ \\t]*from[ \\t]+${escape(mod.slice(0, dot))}[ \\t]+import[ \\t(]+(?:[\\w \\t]+,[ \\t]*)*${escape(mod.slice(dot + 1))}\\b`;
  return new RegExp([js, py, pyFrom].filter(Boolean).join("|"), "m");
}

// Where a repo's code shows each known sponsor tech: { [name]: [{ how, file, line?, what }] }, only those found.
// Worked out once per repo while its files are open, so the texts needn't be kept. Then each project picks the tags
// it lists (sponsorChecks).
//   manifests: [{ path, text }] dependency files; code: [{ path, text }] code files; paths: every file
export function sdkEvidence({ manifests, code, paths }) {
  const evidence = {};
  for (const sdk of SDKS) {
    const found = [];
    const add = (f) => {
      if (found.length < MAX_FOUND && !found.some((x) => x.how === f.how && x.file === f.file)) found.push(f);
    };
    for (const m of manifests) {
      const deps = dependencyText(m.path, m.text);
      const dep = sdk.deps.find((d) => depPattern(d).test(deps));
      if (!dep) continue;
      // The pattern's first group is the character before the name.
      const hit = depPattern(dep).exec(m.text);
      add({ how: "dependency", file: m.path, line: hit ? lineOf(m.text, hit.index + hit[1].length) : undefined, what: dep.replace(/[/.-]$/, "") });
    }
    const patterns = [
      ...sdk.imports.map((mod) => ["import", importPattern(mod), mod.replace(/\/$/, "")]),
      ...sdk.hosts.map((host) => ["api", new RegExp(escape(host), "i"), host]),
      ...(sdk.code ?? []).map((re) => ["code", re, null]),
    ];
    for (const c of code) {
      if (found.length >= MAX_FOUND) break;
      for (const [how, re, what] of patterns) {
        const m = re.exec(c.text);
        if (!m) continue;
        add({ how, file: c.path, line: lineOf(c.text, m.index), what: what ?? m[0].trim().slice(0, 60) });
        break;
      }
    }
    for (const m of manifests) {
      if (found.length >= MAX_FOUND || !sdk.build || !isBuildFile(m.path)) continue;
      const hit = sdk.build.exec(m.text);
      if (hit) add({ how: "build", file: m.path, line: lineOf(m.text, hit.index), what: hit[0].trim().slice(0, 60) });
    }
    for (const re of sdk.files ?? []) {
      const path = paths.find((p) => re.test(p));
      if (path) add({ how: "file", file: path, what: path.split("/").pop() });
    }
    if (found.length) evidence[sdk.name] = found;
  }
  return evidence;
}

// The sponsor tech a project lists, each with where its repo's code shows it (found empty: nowhere).
// evidence: from sdkEvidence, or null with no repo read.
export function sponsorChecks(tags, evidence) {
  return listed(tags).map(({ tag, sdk }) => ({ tag, name: sdk.name, found: evidence?.[sdk.name] ?? [] }));
}
