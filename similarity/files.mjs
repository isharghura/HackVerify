// Which files of a repo are compared: source code someone wrote, not dependencies, build output, minified or
// generated files. Same rules as the big-commit check in src/github.ts, so both count the same code.

export const CODE_EXTENSIONS = new Set(
  ("js jsx ts tsx mjs cjs vue svelte astro py java kt kts swift m mm c h cc cpp cxx hpp cs go rs rb php dart scala " +
    "lua r jl sh bash ps1 sql html htm css scss sass less ex exs erl hs ml clj sol gd glsl hlsl shader ino zig nim elm")
    .split(" "),
);
const SKIPPED_DIRS = new Set(
  ("node_modules vendor dist build out .next .nuxt .svelte-kit .output target venv .venv env __pycache__ site-packages pods " +
    ".gradle coverage .expo .dart_tool bower_components third_party thirdparty external generated temp obj")
    .split(" "),
);

// Bigger files are data or generated, not something a team wrote by hand.
export const MAX_FILE_BYTES = 300_000;

// A path inside a dependency, build output or generated folder.
export const inSkippedDir = (path) => path.toLowerCase().split("/").slice(0, -1).some((dir) => SKIPPED_DIRS.has(dir));

export function isCodeFile(path) {
  const parts = path.toLowerCase().split("/");
  const name = parts[parts.length - 1];
  if (parts.slice(0, -1).some((dir) => SKIPPED_DIRS.has(dir))) return false;
  if (parts.slice(0, -1).join("/").endsWith("components/ui")) return false;
  if (/\.(min|bundle|chunk)\.[a-z]+$/.test(name) || name.endsWith(".d.ts")) return false;
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return CODE_EXTENSIONS.has(ext);
}

// Minified or generated code has very long lines.
export function looksGenerated(text) {
  const lines = text.split("\n", 400);
  const long = lines.filter((l) => l.length > 400).length;
  return long > 3 || (lines.length > 0 && text.length / Math.max(1, text.split("\n").length) > 250);
}

// Patterns for git sparse checkout: only code files are fetched, never images, data or dependencies.
export const SPARSE_PATTERNS = [
  ...[...CODE_EXTENSIONS].map((ext) => `*.${ext}`),
  ...[...SKIPPED_DIRS].map((dir) => `!**/${dir}/`),
];

// Extra rules for comparing, beyond isCodeFile: files that are the same in many repos without anyone copying.
// Libraries people drop in whole (jQuery, stb_image.h, sponsor sample libraries).
const VENDORED =
  /^(jquery|bootstrap|popper|lodash|underscore|three|d3|chart|moment|swiper|aos|gsap|stb_[a-z_]+|glad|khrplatform|imgui[a-z_]*|miniaudio|sqlite3|json|catch|doctest|httplib|tinyobjloader|lib8tion|fastled)([.-][\w.-]*)?\.[a-z]+$/;
// Native app shells that Flutter, React Native and Expo generate.
const PLATFORM_DIRS = new Set(["ios", "android", "windows", "linux", "macos"]);

// paths: every file of the repo, to see whether a platform folder sits next to a Flutter or JS app.
export function comparedFiles(paths) {
  const all = new Set(paths);
  return paths.filter((path) => {
    if (!isCodeFile(path)) return false;
    const parts = path.split("/");
    const name = parts[parts.length - 1].toLowerCase();
    // Database migrations are generated from models.
    if (parts.slice(0, -1).some((d) => d.toLowerCase() === "migrations")) return false;
    if (VENDORED.test(name)) return false;
    // The test every new Flutter app starts with.
    if (path.endsWith("test/widget_test.dart")) return false;
    const platform = parts.findIndex((d, i) => i < parts.length - 1 && PLATFORM_DIRS.has(d.toLowerCase()));
    if (platform >= 0) {
      const prefix = parts.slice(0, platform).join("/");
      const at = (f) => all.has(prefix ? `${prefix}/${f}` : f);
      if (at("pubspec.yaml") || at("package.json")) return false;
    }
    return true;
  });
}
