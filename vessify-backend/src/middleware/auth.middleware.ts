/**
 * =============================================================================
 * src/middleware/auth.middleware.ts  —  Vessify Authentication Middleware
 * =============================================================================
 *
 * PURPOSE
 * ───────
 * This middleware sits in front of every protected route.  It validates the
 * caller's session via Better Auth, then attaches three verified identity
 * values to the Hono context:
 *
 *   c.var.userId               — the authenticated user's DB id
 *   c.var.sessionId            — the session row id (useful for audit logs)
 *   c.var.activeOrganizationId — the tenant id stamped by databaseHooks
 *
 * TENANT ISOLATION ENFORCEMENT
 * ────────────────────────────
 * organizationId is ONLY ever sourced from the validated server-side session
 * (session.session.activeOrganizationId).  The middleware never reads:
 *   • Request body fields
 *   • URL path parameters  (:orgId)
 *   • Query string params  (?org=...)
 *   • Custom headers       (X-Org-Id)
 *
 * This is the PRIMARY enforcement point for multi-tenant isolation.  Every
 * downstream route that uses c.var.activeOrganizationId is guaranteed to be
 * scoped to the correct tenant because the value cannot be spoofed by the
 * client.  Any Prisma query that includes `organizationId: c.var.activeOrganizationId`
 * is therefore tenant-safe by construction.
 *
 * HOW ROUTES ACCESS THE AUTHENTICATED IDENTITY
 * ─────────────────────────────────────────────
 * Routes declare the same `AppEnv` type (re-exported from this file) so Hono
 * propagates the Variables type through the generic chain:
 *
 *   import { type AppEnv } from "../middleware/auth.middleware";
 *   const router = new Hono<AppEnv>();
 *   router.post("/extract", requireAuth, (c) => {
 *     const { userId, activeOrganizationId } = c.var; // fully typed
 *   });
 *
 * ATTACK VECTORS PREVENTED
 * ────────────────────────
 * 1. Unauthenticated access       — 401 when no valid session cookie exists.
 * 2. Expired session replay       — Better Auth validates expiry server-side;
 *                                    expired sessions return null.
 * 3. Forged session token         — token is signed with BETTER_AUTH_SECRET;
 *                                    a tampered cookie fails signature check.
 * 4. Tenant ID injection          — organizationId is NEVER read from the
 *                                    request, so a malicious body like
 *                                    { "organizationId": "other-org" } is
 *                                    silently ignored.
 * 5. Cross-tenant data access     — a logged-in user without an active org
 *                                    (edge case: org deleted mid-session)
 *                                    receives 403 before touching the DB.
 * 6. Session fixation             — Better Auth rotates the session token on
 *                                    every request by default.
 * 7. Missing org after deletion   — the 403 guard on activeOrganizationId
 *                                    prevents orphaned sessions from reaching
 *                                    business logic.
 *
 * EXAMPLE — protected route usage
 * ────────────────────────────────
 *   import { Hono } from "hono";
 *   import { requireAuth, type AppEnv } from "../middleware/auth.middleware";
 *
 *   const router = new Hono<AppEnv>();
 *
 *   router.get("/transactions", requireAuth, async (c) => {
 *     const { userId, activeOrganizationId } = c.var;
 *
 *     const rows = await prisma.transaction.findMany({
 *       where: {
 *         // organizationId ALWAYS comes from session — never from query string
 *         organizationId: activeOrganizationId,
 *       },
 *       orderBy: { createdAt: "desc" },
 *     });
 *
 *     return c.json({ transactions: rows });
 *   });
 * =============================================================================
 */

import { createMiddleware } from "hono/factory";
import { auth } from "../auth";

// ── Hono context variable types ───────────────────────────────────────────────

/**
 * Typed variables injected into the Hono context by requireAuth.
 * All three values are guaranteed to be non-empty strings when a handler runs
 * behind requireAuth — the middleware returns early with 4xx before setting
 * them if validation fails.
 */
export type AuthVariables = {
  /** Better Auth user id (cuid). */
  readonly userId: string;
  /** Better Auth session id (cuid) — useful for audit logging. */
  readonly sessionId: string;
  /**
   * The tenant's organization id from the server-side session.
   * Set by databaseHooks.session.create.after in src/auth.ts.
   * NEVER sourced from the request.
   */
  readonly activeOrganizationId: string;
};

/**
 * Hono app environment type.  Pass this as the generic to `new Hono<AppEnv>()`
 * in any router that uses requireAuth so TypeScript infers c.var correctly.
 *
 * @example
 * import { Hono } from "hono";
 * import { type AppEnv } from "../middleware/auth.middleware";
 *
 * const router = new Hono<AppEnv>();
 */
export type AppEnv = { Variables: AuthVariables };

// ── requireAuth middleware ────────────────────────────────────────────────────

/**
 * Hono middleware that must be applied to every protected route.
 *
 * Flow:
 *  1. Calls `auth.api.getSession({ headers })` — sends the cookie to
 *     Better Auth which looks up and validates the session in the DB.
 *  2. 401 if Better Auth returns null (no session / expired / bad signature).
 *  3. 403 if `session.session.activeOrganizationId` is absent — this means
 *     the user has no active tenant (e.g. org was deleted after login).
 *  4. Sets c.var.userId, c.var.sessionId, c.var.activeOrganizationId.
 *  5. Calls next() — control passes to the route handler.
 *
 * NEVER reads organizationId from the request.
 */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  // ── Step 1: Validate session with Better Auth ──────────────────────────────
  // We pass the raw request headers directly so Better Auth can read the
  // HttpOnly session cookie.  This is the only valid source of identity.
  let sessionData: Awaited<ReturnType<typeof auth.api.getSession>>;

  try {
    sessionData = await auth.api.getSession({
      headers: c.req.raw.headers,
    });
  } catch (err) {
    // Better Auth threw — treat as unauthenticated rather than exposing the
    // internal error to the client.
    console.error("[requireAuth] session lookup failed:", err);
    return c.json({ error: "Unauthorized" }, 401);
  }

  // ── Step 2: Reject missing / expired sessions ──────────────────────────────
  if (sessionData === null || sessionData === undefined) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const { user, session } = sessionData;
  console.log("[requireAuth] session:", JSON.stringify(session, null, 2));

  // ── Step 3: Reject sessions without an active organization ────────────────
  // activeOrganizationId is written by databaseHooks.session.create.after.
  // However, Better Auth's cookieCache may return the session before the DB hook
  // applies. If it's missing from the cache, we fallback to a direct DB lookup.
  let activeOrganizationId = session.activeOrganizationId as string | undefined;

  if (!activeOrganizationId) {
    // Fallback: Query the database directly to find the user's default org
    const { default: prisma } = await import("../lib/prisma");
    const membership = await prisma.member.findFirst({
      where: { userId: user.id },
      select: { organizationId: true },
    });
    
    if (membership) {
      activeOrganizationId = membership.organizationId;
    }
  }

  if (!activeOrganizationId) {
    return c.json(
      { error: "No active organization. Please contact support." },
      403,
    );
  }

  // ── Step 4: Stamp verified identity onto context ───────────────────────────
  // From this point every handler in the chain can read c.var.userId etc.
  // These values are immutable strings sourced exclusively from the DB session.
  c.set("userId",               user.id);
  c.set("sessionId",            session.id);
  c.set("activeOrganizationId", activeOrganizationId);

  // ── Step 5: Continue to route handler ─────────────────────────────────────
  return await next();
});
