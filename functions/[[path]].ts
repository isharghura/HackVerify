import app from "../src/app";
import type { Bindings } from "../src/env";

// Every dynamic route (listed in public/_routes.json) goes through the Hono app.
export const onRequest: PagesFunction<Bindings> = (ctx) =>
  app.fetch(ctx.request, ctx.env, {
    waitUntil: ctx.waitUntil.bind(ctx),
    passThroughOnException: ctx.passThroughOnException.bind(ctx),
    props: {},
  });
