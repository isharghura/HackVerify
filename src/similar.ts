// Comparing a project with a team member's older project by what Devpost shows on the portfolio:
// the name and the one-line tagline. Cheap (no extra requests), so it decides which older projects to open.

const STOPWORDS = new Set(
  ("a an and app are as at be by for from in into is it its of on or our that the this to we with you your " +
    "using use uses made make build built help helps platform tool ai")
    .split(" "),
);

// A project's title and tagline are compared with hundreds of repos and older projects, so each text's words are
// worked out once. Bounded, since a Worker can serve many requests with the same memory.
const seen = new Map<string, string[]>();

export function words(text: string | null | undefined): string[] {
  if (!text) return [];
  const known = seen.get(text);
  if (known) return known;
  const result = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
  if (seen.size >= 5000) seen.clear();
  seen.set(text, result);
  return result;
}

function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const A = new Set(a);
  const B = new Set(b);
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

// Same name: equal once punctuation, case and filler words are gone (one-word names must match exactly).
export function sameName(a: string | null, b: string | null): boolean {
  const wa = words(a);
  const wb = words(b);
  if (wa.length === 0 || wb.length === 0) return false;
  if (wa.join(" ") === wb.join(" ")) return true;
  return Math.min(wa.length, wb.length) >= 2 && jaccard(wa, wb) >= 0.75;
}

// Similar tagline: most meaningful words shared, and enough words that it isn't chance.
export function similarTagline(a: string | null, b: string | null): boolean {
  const wa = words(a);
  const wb = words(b);
  return Math.min(new Set(wa).size, new Set(wb).size) >= 4 && jaccard(wa, wb) >= 0.5;
}

// "QuickPulse" vs "quick-pulse": compare with camelCase split, and also with the words run together.
const splitCamel = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2");

export function sameRepoName(title: string | null, repo: string | null): boolean {
  if (!title || !repo) return false;
  if (sameName(splitCamel(title), splitCamel(repo))) return true;
  const a = words(title).join("");
  const b = words(splitCamel(repo)).join("");
  return a.length >= 5 && a === b;
}

// A repo description like the tagline. GitHub descriptions are usually shorter than Devpost taglines, so this asks
// how much of the shorter one the other covers, and needs more words in common than a tagline match does.
export function similarDescription(tagline: string | null, description: string | null): boolean {
  const a = new Set(words(tagline));
  const b = new Set(words(description));
  const small = Math.min(a.size, b.size);
  if (small < 5) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both >= 5 && both / small >= 0.7;
}
