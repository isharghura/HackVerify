import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import type { AppEnv } from "./env";

const SESSION_COOKIE = "hv_session";
const VISITOR_COOKIE = "hv_visitor";
const STATE_COOKIE = "hv_oauth_state";
const SESSION_SECONDS = 60 * 60 * 24 * 7;
// Browsers cap cookies at 400 days.
const VISITOR_SECONDS = 60 * 60 * 24 * 400;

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

// Someone who isn't signed in owns their checks through this browser cookie. It is signed, so nobody can
// pick another visitor's id and read their checks.
export async function readVisitor(c: Context<AppEnv>): Promise<string | null> {
  const value = await getSignedCookie(c, c.env.SESSION_SECRET, VISITOR_COOKIE);
  return value && /^[0-9a-f-]{36}$/.test(value) ? value : null;
}

async function newVisitor(c: Context<AppEnv>): Promise<string> {
  const id = crypto.randomUUID();
  await setSignedCookie(c, VISITOR_COOKIE, id, c.env.SESSION_SECRET, {
    path: "/",
    httpOnly: true,
    secure: secure(c),
    sameSite: "Lax",
    maxAge: VISITOR_SECONDS,
  });
  return id;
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

export const accountOwner = (linkedinId: string) => `li:${linkedinId}`;
export const visitorOwner = (visitorId: string) => `v:${visitorId}`;

// Who is asking: their account if signed in, else their browser. Sets owner to null for a browser that has
// never run a check, so read-only routes show nothing without handing out a cookie.
export const identify: MiddlewareHandler<AppEnv> = async (c, next) => {
  const linkedinId = await readSession(c);
  const visitor = linkedinId ? null : await readVisitor(c);
  c.set("linkedinId", linkedinId);
  c.set("owner", linkedinId ? accountOwner(linkedinId) : visitor ? visitorOwner(visitor) : null);
  await next();
};

// For starting a check: make sure this browser has an owner id, creating the visitor cookie if needed.
export async function ensureOwner(c: Context<AppEnv>): Promise<string> {
  const owner = c.get("owner");
  if (owner) return owner;
  const created = visitorOwner(await newVisitor(c));
  c.set("owner", created);
  return created;
}
