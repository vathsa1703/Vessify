/**
 * tests/security.test.ts
 * ───────────────────────
 * Security tests for tenant isolation and authentication enforcement.
 *
 * ESM mocking: uses jest.unstable_mockModule() + dynamic import().
 */

import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import { Hono } from "hono";
import { Decimal } from "@prisma/client/runtime/library";

// ── Mocks registered BEFORE any import of modules under test ──────────────────

const mockPrisma = {
  transaction: {
    create:     jest.fn<any>(),
    findMany:   jest.fn<any>(),
    findFirst:  jest.fn<any>(),
    deleteMany: jest.fn<any>(),
  },
};

jest.unstable_mockModule("../src/lib/prisma", () => ({
  default: mockPrisma,
}));

const mockGetSession = jest.fn<any>();

jest.unstable_mockModule("../src/auth", () => ({
  auth: { api: { getSession: mockGetSession } },
}));

// ── Dynamic imports AFTER mocks ───────────────────────────────────────────────
let app: Hono;

beforeAll(async () => {
  const { transactionsRouter } = await import("../src/routes/transactions");
  app = new Hono();
  app.route("/api/transactions", transactionsRouter);
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const ORG_A  = "org-tenant-A";
const ORG_B  = "org-tenant-B";
const USER_A = "user-tenant-A";
const USER_B = "user-tenant-B";

function sessionFor(userId: string, orgId: string | null) {
  return {
    user:    { id: userId, email: `${userId}@test.com` },
    session: { id: `sess-${userId}`, userId, activeOrganizationId: orgId },
  };
}

function dec(n: number) { return new Decimal(n); }

function txRow(orgId: string) {
  return {
    id: "tx-sec-001", userId: USER_A, organizationId: orgId,
    rawText: "test", date: new Date(), description: "test",
    amount: dec(-100), balance: null, confidence: 1.0, createdAt: new Date(),
  };
}

async function req(
  path: string,
  session: ReturnType<typeof sessionFor> | null,
  init: RequestInit = {},
) {
  mockGetSession.mockResolvedValueOnce(session);
  return app.request(path, {
    method: "GET",
    ...init,
    headers: {
      "Content-Type": "application/json",
      "Cookie": session ? "better-auth.session_token=valid" : "",
      ...(init.headers ?? {}),
    },
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. UNAUTHENTICATED REQUESTS
// ═════════════════════════════════════════════════════════════════════════════

describe("Security — Unauthenticated requests return 401", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-SEC-01  GET /api/transactions (no session) → 401", async () => {
    const res = await req("/api/transactions", null);
    expect(res.status).toBe(401);
    expect(mockPrisma.transaction.findMany).not.toHaveBeenCalled();
  });

  test("TC-SEC-02  GET /api/transactions/:id (no session) → 401", async () => {
    const res = await req("/api/transactions/tx-001", null);
    expect(res.status).toBe(401);
    expect(mockPrisma.transaction.findFirst).not.toHaveBeenCalled();
  });

  test("TC-SEC-03  POST /api/transactions/extract (no session) → 401", async () => {
    const res = await req("/api/transactions/extract", null, {
      method: "POST",
      body: JSON.stringify({ text: "Amount: -100.00" }),
    });
    expect(res.status).toBe(401);
    expect(mockPrisma.transaction.create).not.toHaveBeenCalled();
  });

  test("TC-SEC-04  DELETE /api/transactions/:id (no session) → 401", async () => {
    const res = await req("/api/transactions/tx-001", null, { method: "DELETE" });
    expect(res.status).toBe(401);
    expect(mockPrisma.transaction.deleteMany).not.toHaveBeenCalled();
  });

  test("TC-SEC-05  getSession throws (tampered token) → 401", async () => {
    mockGetSession.mockRejectedValueOnce(new Error("JWT signature mismatch"));
    const res = await app.request("/api/transactions", {
      headers: { "Cookie": "better-auth.session_token=tampered-value" },
    });
    expect((await res).status).toBe(401);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. MISSING ACTIVE ORGANIZATION
// ═════════════════════════════════════════════════════════════════════════════

describe("Security — Missing activeOrganizationId returns 403", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-SEC-06  null activeOrganizationId → 403 on GET /", async () => {
    const res = await req("/api/transactions", sessionFor(USER_A, null));
    expect(res.status).toBe(403);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/organization/i);
    expect(mockPrisma.transaction.findMany).not.toHaveBeenCalled();
  });

  test("TC-SEC-07  null activeOrganizationId → 403 on POST /extract", async () => {
    const res = await req("/api/transactions/extract", sessionFor(USER_A, null), {
      method: "POST",
      body: JSON.stringify({ text: "Date: 11 Dec 2025\nAmount: -420.00" }),
    });
    expect(res.status).toBe(403);
    expect(mockPrisma.transaction.create).not.toHaveBeenCalled();
  });

  test("TC-SEC-08  null activeOrganizationId → 403 on DELETE", async () => {
    const res = await req("/api/transactions/tx-001", sessionFor(USER_A, null), {
      method: "DELETE",
    });
    expect(res.status).toBe(403);
    expect(mockPrisma.transaction.deleteMany).not.toHaveBeenCalled();
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. CROSS-TENANT ACCESS BLOCKED
// ═════════════════════════════════════════════════════════════════════════════

describe("Security — Cross-tenant access blocked", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-SEC-09  User-B cannot read User-A transaction → 404 (no existence disclosure)", async () => {
    mockPrisma.transaction.findFirst.mockResolvedValueOnce(null);

    const res = await req("/api/transactions/tx-sec-001", sessionFor(USER_B, ORG_B));
    expect(res.status).toBe(404);

    const findCall = mockPrisma.transaction.findFirst.mock.calls[0] as [
      { where: { organizationId: string } }
    ];
    expect(findCall[0].where.organizationId).toBe(ORG_B);
  });

  test("TC-SEC-10  User-B cannot delete User-A transaction → 404", async () => {
    mockPrisma.transaction.deleteMany.mockResolvedValueOnce({ count: 0 });

    const res = await req("/api/transactions/tx-sec-001", sessionFor(USER_B, ORG_B), {
      method: "DELETE",
    });
    expect(res.status).toBe(404);

    const delCall = mockPrisma.transaction.deleteMany.mock.calls[0] as [
      { where: { organizationId: string } }
    ];
    expect(delCall[0].where.organizationId).toBe(ORG_B);
  });

  test("TC-SEC-11  List for User-B only queries ORG_B records", async () => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce([txRow(ORG_B)]);

    await req("/api/transactions", sessionFor(USER_B, ORG_B));

    const listCall = mockPrisma.transaction.findMany.mock.calls[0] as [
      { where: { organizationId: string } }
    ];
    expect(listCall[0].where.organizationId).toBe(ORG_B);
    expect(listCall[0].where.organizationId).not.toBe(ORG_A);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. CLIENT-SUPPLIED organizationId IS IGNORED
// ═════════════════════════════════════════════════════════════════════════════

describe("Security — Client-supplied organizationId is always ignored", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-SEC-12  organizationId in body is discarded on POST /extract", async () => {
    mockPrisma.transaction.create.mockResolvedValueOnce(txRow(ORG_A));

    await req("/api/transactions/extract", sessionFor(USER_A, ORG_A), {
      method: "POST",
      body: JSON.stringify({
        text: "Date: 11 Dec 2025\nAmount: -100.00\nDescription: Test",
        organizationId: "attacker-org-999",
      }),
    });

    const createCall = mockPrisma.transaction.create.mock.calls[0] as [
      { data: { organizationId: string } }
    ];
    expect(createCall[0].data.organizationId).toBe(ORG_A);
    expect(createCall[0].data.organizationId).not.toBe("attacker-org-999");
  });

  test("TC-SEC-13  organizationId in query string does not affect list scope", async () => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce([]);

    await req(
      "/api/transactions?organizationId=attacker-org-999&limit=5",
      sessionFor(USER_A, ORG_A),
    );

    const listCall = mockPrisma.transaction.findMany.mock.calls[0] as [
      { where: { organizationId: string } }
    ];
    expect(listCall[0].where.organizationId).toBe(ORG_A);
    expect(listCall[0].where.organizationId).not.toBe("attacker-org-999");
  });

  test("TC-SEC-14  Path param :id cannot bypass org scoping", async () => {
    mockPrisma.transaction.findFirst.mockResolvedValueOnce(null);

    await req("/api/transactions/some-other-orgs-tx", sessionFor(USER_A, ORG_A));

    const findCall = mockPrisma.transaction.findFirst.mock.calls[0] as [
      { where: { id: string; organizationId: string } }
    ];
    expect(findCall[0].where.organizationId).toBe(ORG_A);
    expect(findCall[0].where.id).toBe("some-other-orgs-tx");
  });
});
