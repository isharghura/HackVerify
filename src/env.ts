export type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  LINKEDIN_CLIENT_ID: string;
  LINKEDIN_CLIENT_SECRET: string;
  GITHUB_API_TOKEN: string;
  SESSION_SECRET: string;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: { linkedinId: string };
};

export const NO_GITHUB = "no GitHub link found";

// Free Workers may make 50 outside fetches per request. Each batch stays under that.
export const FETCH_BUDGET = 44;

export const now = () => new Date().toISOString();
