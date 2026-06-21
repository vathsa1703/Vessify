import { createAuthClient } from "better-auth/react";
import { organizationClient } from "better-auth/client/plugins";

/**
 * Better Auth client instance shared across all frontend code.
 *
 * - baseURL points to the Hono backend (set via NEXT_PUBLIC_BACKEND_URL).
 * - organizationClient() adds authClient.organization.* methods for
 *   switching active org, listing memberships, etc.
 * - credentials: "include" is handled automatically by Better Auth's
 *   fetch wrapper so the HttpOnly session cookie is always sent.
 */
export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:4000",
  plugins: [organizationClient()],
});

/** Convenience re-exports so callers don't need to import authClient everywhere. */
export const {
  signIn,
  signOut,
  signUp,
  useSession,
  organization,
} = authClient;
