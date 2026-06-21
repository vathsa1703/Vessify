import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { auth } from "./auth";
import { transactionsRouter } from "./routes/transactions";

/**
 * Hono application entry point for the Vessify backend.
 *
 * Routing strategy:
 * ─────────────────
 * - ALL /api/auth/* requests are forwarded directly to Better-Auth's internal
 *   handler via `auth.handler`. Better-Auth inspects the full path after
 *   /api/auth and dispatches to the correct sub-route
 *   (sign-up/email, sign-in/email, session, etc.).
 *
 * - Business routes (transactions) are mounted separately and protected by
 *   the auth middleware defined in middleware/auth.middleware.ts.
 *
 * CORS:
 * ─────
 * - Only the frontend origin is allowed.
 * - `credentials: true` is required so the browser sends the HttpOnly session
 *   cookie cross-origin.
 *
 * Port:
 * ─────
 * - Defaults to 4000; override with PORT env var.
 */

const app = new Hono();

// ── Global Middleware ────────────────────────────────────────────────────────

app.use("*", logger());

app.use(
  "*",
  cors({
    origin: process.env.FRONTEND_URL ?? "http://localhost:3000",
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    // Essential: lets the browser include the HttpOnly session cookie
    credentials: true,
    maxAge: 600, // pre-flight cache: 10 minutes
  })
);

// ── Health Check ─────────────────────────────────────────────────────────────

app.get("/health", (c) => c.json({ status: "ok", timestamp: new Date().toISOString() }));

// ── Better Auth Handler ───────────────────────────────────────────────────────
//
// Better-Auth expects to handle requests at a path prefix; we mount it at
// /api/auth so the client-side SDK (NEXT_PUBLIC_BACKEND_URL + /api/auth)
// lines up correctly.
//
// Hono passes the raw Request object; Better-Auth returns a standard Response.

app.on(["GET", "POST"], "/api/auth/**", (c) => auth.handler(c.req.raw));

// ── Transaction Routes ────────────────────────────────────────────────────────
//
// Auth middleware is applied per-route inside routes/transactions.ts.
// The router is imported statically so TypeScript can verify all route types.

app.route("/api/transactions", transactionsRouter);

// ── 404 Fallback ─────────────────────────────────────────────────────────────

app.notFound((c) => c.json({ error: "Not found" }, 404));

// ── Error Handler ─────────────────────────────────────────────────────────────

app.onError((err, c) => {
  console.error("[unhandled error]", err);
  return c.json({ error: "Internal server error" }, 500);
});

// ── Start Server ─────────────────────────────────────────────────────────────
import { serve } from "@hono/node-server";

const port = Number(process.env.PORT ?? 4000);

console.log(`\u{1F680}  Vessify backend listening on http://localhost:${port}`);

serve({
  fetch: app.fetch,
  port,
});
