import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { prismaAdapter } from "better-auth/adapters/prisma";
import prisma from "./lib/prisma";

/**
 * Better Auth instance for the Vessify backend.
 *
 * Design decisions (all based on official Better-Auth docs):
 *
 * 1. `betterAuth()` is the correct top-level factory (not `createAuth`).
 * 2. `organization` is imported from `"better-auth/plugins"` (not a sub-path).
 * 3. Post-registration logic lives in `databaseHooks.user.create.after`.
 *    - There is NO `callbacks.afterSignUp` in Better-Auth.
 *    - We call Prisma directly instead of `auth.api.createOrganization()` to
 *      avoid the `allowUserToCreateOrganization` guard that can block server
 *      calls and to guarantee atomicity.
 * 4. `activeOrganizationId` is stamped onto EVERY new session via
 *    `databaseHooks.session.create.after`. At that point we look up the
 *    user's sole membership and write the org id into the session row.
 *    The user-create hook runs first (org is created), then every subsequent
 *    session creation inherits the active org automatically.
 * 5. Sessions are server-side DB sessions (HttpOnly cookie). Better-Auth
 *    handles cookie signing with `BETTER_AUTH_SECRET`.
 */

export const auth = betterAuth({
  // ── Core ────────────────────────────────────────────────────────────────
  secret: process.env.BETTER_AUTH_SECRET,

  baseURL: process.env.BETTER_AUTH_URL, // e.g. http://localhost:4000

  trustedOrigins: [
    process.env.FRONTEND_URL ?? "http://localhost:3000",
  ],

  // ── Database ─────────────────────────────────────────────────────────────
  database: prismaAdapter(prisma, { provider: "postgresql" }),

  // ── Email & Password ──────────────────────────────────────────────────────
  emailAndPassword: {
    enabled: true,
    // Minimum 8 chars enforced at the API level
    minPasswordLength: 8,
  },

  // ── Session ───────────────────────────────────────────────────────────────
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days in seconds
    // Better-Auth rotates the session token on every request by default;
    // explicitly keep the cookie HttpOnly (it is by default, listed for clarity)
    cookieCache: {
      enabled: true,
      maxAge: 60 * 5, // cache session data for 5 min to reduce DB reads
    },
  },

  // ── Plugins ───────────────────────────────────────────────────────────────
  plugins: [
    organization({
      // Prevent arbitrary org creation from the client; every org is
      // provisioned server-side in the databaseHook below.
      allowUserToCreateOrganization: false,
    }),
  ],

  // ── Database Hooks ────────────────────────────────────────────────────────
  databaseHooks: {
    user: {
      create: {
        /**
         * Runs AFTER a new User row is committed to the database.
         * We use Prisma directly (not `auth.api.createOrganization`) to:
         *   a) bypass the `allowUserToCreateOrganization: false` guard, and
         *   b) create the org + member in a single round-trip.
         */
        after: async (user) => {
          const emailSlug = user.email
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "-")
            .replace(/-+/g, "-")
            .replace(/^-|-$/g, "");

          // Create a private org for this user and add them as owner.
          await prisma.organization.create({
            data: {
              name: `${user.email}-org`,
              // slug must be unique — combine sanitised email + user id suffix
              slug: `${emailSlug}-${user.id.slice(-8)}`,
              members: {
                create: {
                  userId: user.id,
                  role: "owner",
                },
              },
            },
          });
        },
      },
    },

    session: {
      create: {
        /**
         * Runs AFTER a new Session row is committed to the database.
         * At this point the user already has an org (created above in
         * user.create.after). We stamp `activeOrganizationId` onto the
         * session so every API handler can read it from the session context
         * without a separate lookup.
         *
         * NOTE: Better-Auth's `Session` model has `activeOrganizationId` as
         * an optional field added by the organization plugin. We update it
         * here only when it is not already set (e.g., re-logins).
         */
        after: async (session) => {
          // Only stamp if not already set (avoids overwriting deliberate
          // org switches made via authClient.organization.setActive()).
          if (session.activeOrganizationId) return;

          const membership = await prisma.member.findFirst({
            where: { userId: session.userId },
            select: { organizationId: true },
          });

          if (!membership) return;

          await prisma.session.update({
            where: { id: session.id },
            data: { activeOrganizationId: membership.organizationId },
          });
        },
      },
    },
  },
});
