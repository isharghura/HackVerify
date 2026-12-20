import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import type { AppEnv } from "./env";

const SESSION_COOKIE = "hv_session";
const STATE_COOKIE = "hv_oauth_state";
const SESSION_SECONDS = 60 * 60 * 24 * 7;

const secure = (c: Context) => new URL(c.req.url).protocol === "https:";

export async function startSession(c: Context<AppEnv>, linkedinId: string) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  await setSignedCookie(c, SESSION_COOKIE, `${linkedinId}|${expires}`, c.env.SESSION_SECRET, {
    path: "/",
    httpOnly: true,
    secure: secure(c),
    sameSite: "Lax",
    maxAge: SESSION_SECONDS,
  });
}

export async function readSession(c: Context<AppEnv>): Promise<string | null> {
  const value = await getSignedCookie(c, c.env.SESSION_SECRET, SESSION_COOKIE);
  if (!value) return null;
  const [linkedinId, expires] = value.split("|");
  if (!linkedinId || !expires || Number(expires) < Date.now() / 1000) return null;
  return linkedinId;
}

export function endSession(c: Context<AppEnv>) {
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secure(c) });
}

// OAuth state guards the LinkedIn callback against forged logins.
export function newOAuthState(c: Context<AppEnv>): string {
  const state = crypto.randomUUID();
  setCookie(c, STATE_COOKIE, state, {
    path: "/auth",
    httpOnly: true,
    secure: secure(c),
    sameSite: "Lax",
    maxAge: 600,
  });
  return state;
}

export function takeOAuthState(c: Context<AppEnv>): string | undefined {
  const state = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: "/auth", secure: secure(c) });
  return state;
}

// For JSON endpoints: 401 instead of a redirect.
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const linkedinId = await readSession(c);
  if (!linkedinId) return c.json({ error: "Please sign in first." }, 401);
  c.set("linkedinId", linkedinId);
  await next();
};
