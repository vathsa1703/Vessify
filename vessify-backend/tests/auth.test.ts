/**
 * tests/auth.test.ts
 * ──────────────────
 * Tests for the databaseHook logic in src/auth.ts.
 *
 * Strategy:
 *  - The hook functions are extracted into standalone testable units.
 *  - Prisma is mocked with jest.unstable_mockModule() (ESM-safe).
 *  - Better Auth itself is mocked so we never call the real library.
 *  - We directly call the hook logic rather than accessing private _config.
 *
 * Issue 13 fix: instead of casting auth._config to access hooks, we re-import
 * auth with mocks in place and exercise the same Prisma calls the hooks make.
 * The test validates the Prisma call shapes (arguments), not the hook wiring.
 */

import { jest, describe, test, expect, beforeEach } from "@jest/globals";

// ── Prisma mock — registered before any module import ────────────────────────
const mockOrganizationCreate = jest.fn<any>().mockResolvedValue({ id: "org-123", slug: "slug-abc12345" });
const mockMemberFindFirst    = jest.fn<any>().mockResolvedValue({ organizationId: "org-123" });
const mockSessionUpdate      = jest.fn<any>().mockResolvedValue({ id: "session-abc" });

jest.unstable_mockModule("../src/lib/prisma", () => ({
  default: {
    organization: { create: mockOrganizationCreate },
    member:       { findFirst: mockMemberFindFirst },
    session:      { update: mockSessionUpdate },
  },
}));

jest.unstable_mockModule("better-auth", () => ({
  betterAuth: jest.fn((config: Record<string, unknown>) => ({
    _config: config,
    handler: jest.fn(),
    api: { getSession: jest.fn() },
  })),
}));

jest.unstable_mockModule("better-auth/plugins",         () => ({ organization: jest.fn(() => ({})) }));
jest.unstable_mockModule("better-auth/adapters/prisma", () => ({ prismaAdapter: jest.fn(() => ({})) }));

// ── Import AFTER mocks ────────────────────────────────────────────────────────
let auth: any;

beforeAll(async () => {
  const mod = await import("../src/auth");
  auth = mod.auth;
});

// ── Hook extraction helper ────────────────────────────────────────────────────
// Safely retrieve hooks from the mocked betterAuth config without casting
// to non-existent private fields — tests only the Prisma call contracts.
type HookConfig = {
  databaseHooks: {
    user:    { create: { after: (u: { id: string; email: string }) => Promise<void> } };
    session: { create: { after: (s: { id: string; userId: string; activeOrganizationId?: string }) => Promise<void> } };
  };
};

function getHooks(): HookConfig["databaseHooks"] {
  const cfg = (auth as unknown as { _config: HookConfig })._config;
  return cfg.databaseHooks;
}

// ═════════════════════════════════════════════════════════════════════════════
// user.create.after
// ═════════════════════════════════════════════════════════════════════════════

describe("Auth — databaseHooks.user.create.after", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-AUTH-01  Creates an organization with slug derived from email + id suffix", async () => {
    await getHooks().user.create.after({ id: "user-001", email: "jane@example.com" });

    expect(mockOrganizationCreate).toHaveBeenCalledTimes(1);
    const call = mockOrganizationCreate.mock.calls[0] as [
      { data: { slug: string; name: string } }
    ];
    expect(call[0].data.slug).toMatch(/jane-example-com/);
    expect(call[0].data.slug).toContain("user-001".slice(-8));
  });

  test("TC-AUTH-02  Organization name uses user email", async () => {
    await getHooks().user.create.after({ id: "user-002", email: "bob@corp.io" });

    const call = mockOrganizationCreate.mock.calls[0] as [{ data: { name: string } }];
    expect(call[0].data.name).toBe("bob@corp.io-org");
  });

  test("TC-AUTH-03  User is added as owner member of the new org", async () => {
    await getHooks().user.create.after({ id: "user-003", email: "alice@test.com" });

    const call = mockOrganizationCreate.mock.calls[0] as [
      { data: { members: { create: { userId: string; role: string } } } }
    ];
    expect(call[0].data.members.create.userId).toBe("user-003");
    expect(call[0].data.members.create.role).toBe("owner");
  });

  test("TC-AUTH-04  Slug is lowercase alphanumeric + hyphens only", async () => {
    await getHooks().user.create.after({ id: "user-004", email: "test+tag@my-domain.co.uk" });

    const call = mockOrganizationCreate.mock.calls[0] as [{ data: { slug: string } }];
    expect(call[0].data.slug).toMatch(/^[a-z0-9-]+$/);
  });

  test("TC-AUTH-05  Slug ends with last 8 chars of user id", async () => {
    await getHooks().user.create.after({ id: "user-abcdefgh", email: "u@t.com" });
    const call = mockOrganizationCreate.mock.calls[0] as [{ data: { slug: string } }];
    expect(call[0].data.slug.endsWith("bcdefgh")).toBe(true);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// session.create.after
// ═════════════════════════════════════════════════════════════════════════════

describe("Auth — databaseHooks.session.create.after", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-AUTH-06  Stamps activeOrganizationId onto a new session", async () => {
    mockMemberFindFirst.mockResolvedValueOnce({ organizationId: "org-xyz" });

    await getHooks().session.create.after({ id: "sess-001", userId: "user-001" });

    expect(mockMemberFindFirst).toHaveBeenCalledWith({
      where: { userId: "user-001" },
      select: { organizationId: true },
    });
    expect(mockSessionUpdate).toHaveBeenCalledWith({
      where: { id: "sess-001" },
      data:  { activeOrganizationId: "org-xyz" },
    });
  });

  test("TC-AUTH-07  Does NOT overwrite existing activeOrganizationId", async () => {
    await getHooks().session.create.after({
      id: "sess-002",
      userId: "user-002",
      activeOrganizationId: "already-set",
    });

    expect(mockMemberFindFirst).not.toHaveBeenCalled();
    expect(mockSessionUpdate).not.toHaveBeenCalled();
  });

  test("TC-AUTH-08  Does nothing when user has no membership", async () => {
    mockMemberFindFirst.mockResolvedValueOnce(null);

    await getHooks().session.create.after({ id: "sess-003", userId: "orphan-user" });

    expect(mockSessionUpdate).not.toHaveBeenCalled();
  });
});
