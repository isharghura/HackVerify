export type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  LINKEDIN_CLIENT_ID: string;
  LINKEDIN_CLIENT_SECRET: string;
  GITHUB_API_TOKEN: string;
  SESSION_SECRET: string;
  TURNSTILE_SITE_KEY: string;
  TURNSTILE_SECRET_KEY: string;
  // Code comparison job (see similarity.ts). Without the token (local dev) runs wait for a job started by hand.
  GITHUB_ACTIONS_TOKEN?: string;
  SIMILARITY_JOB_SECRET?: string;
};

export type AppEnv = {
  Bindings: Bindings;
  // owner: whose checks these are, 'li:<linkedin id>' or 'v:<visitor id>'. null: a visitor with no checks yet.
  Variables: { linkedinId: string | null; owner: string | null };
};

export const NO_GITHUB = "no GitHub link found";

// Free Workers may make 50 outside fetches per request. Each batch stays under that.
export const FETCH_BUDGET = 44;

export const now = () => new Date().toISOString();
