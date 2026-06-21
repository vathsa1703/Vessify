/**
 * tests/transactions.test.ts
 * ───────────────────────────
 * Integration tests for /api/transactions/* routes.
 *
 * IMPORTANT — ESM mocking:
 *  This project uses "type": "module". jest.mock() does NOT intercept ES module
 *  imports. The correct API is jest.unstable_mockModule(), which must be called
 *  BEFORE any dynamic import() of the modules under test.
 *
 * Pattern:
 *  1. jest.unstable_mockModule("path", factory)   ← registers intercept
 *  2. const { mod } = await import("path")         ← gets the mock
 *  3. Write tests using the mock handles
 */

import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import { Hono } from "hono";
import { Decimal } from "@prisma/client/runtime/library";

// ── Step 1: Register mocks BEFORE any import of modules under test ────────────

const mockPrisma = {
  transaction: {
    create:     jest.fn<any>(),
    findMany:   jest.fn<any>(),
    findFirst:  jest.fn<any>(),   // ← findFirst (not findUnique) after Issue 6 fix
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

// ── Step 2: Dynamic import AFTER mocks are registered ────────────────────────
let app: Hono;

beforeAll(async () => {
  const { transactionsRouter } = await import("../src/routes/transactions");
  app = new Hono();
  app.route("/api/transactions", transactionsRouter);
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const ORG_ID  = "org-test-001";
const USER_ID = "user-test-001";
const SESS_ID = "sess-test-001";

function makeSession(overrides?: { activeOrganizationId?: string | null }) {
  return {
    user:    { id: USER_ID, email: "test@example.com" },
    session: {
      id: SESS_ID,
      userId: USER_ID,
      activeOrganizationId:
        overrides?.activeOrganizationId !== undefined
          ? overrides.activeOrganizationId
          : ORG_ID,
    },
  };
}

function dec(n: number) { return new Decimal(n); }

function makeTxRow(overrides?: Partial<{
  id: string; amount: number; balance: number | null; organizationId: string;
}>) {
  return {
    id:             overrides?.id ?? "tx-001",
    userId:         USER_ID,
    organizationId: overrides?.organizationId ?? ORG_ID,
    rawText:        "Date: 11 Dec 2025\nAmount: -420.00",
    date:           new Date("2025-12-11T00:00:00.000Z"),
    description:    "STARBUCKS",
    amount:         dec(overrides?.amount ?? -420),
    balance:        overrides?.balance != null ? dec(overrides.balance) : null,
    confidence:     1.0,
    createdAt:      new Date("2026-01-01T00:00:00.000Z"),
  };
}

async function req(
  path: string,
  init: RequestInit = {},
  session: ReturnType<typeof makeSession> | null = makeSession(),
) {
  mockGetSession.mockResolvedValueOnce(session);
  return app.request(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "Cookie": "better-auth.session_token=test-token",
      ...(init.headers ?? {}),
    },
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/transactions/extract
// ═════════════════════════════════════════════════════════════════════════════

describe("POST /api/transactions/extract", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-TX-01  Sample 1 — structured format persists and returns 201", async () => {
    mockPrisma.transaction.create.mockResolvedValueOnce(makeTxRow());

    const res = await req("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({
        text: "Date: 11 Dec 2025\nDescription: STARBUCKS COFFEE MUMBAI\nAmount: -420.00\nBalance after transaction: 18,420.50",
      }),
    });

    expect(res.status).toBe(201);
    const body = await res.json() as { transaction: { amount: number }; confidence: number };
    expect(body.confidence).toBe(1.0);
    expect(body.transaction.amount).toBe(-420);
  });

  test("TC-TX-02  Sample 2 — SMS format with debited keyword", async () => {
    mockPrisma.transaction.create.mockResolvedValueOnce(makeTxRow({ amount: -1250 }));

    const res = await req("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({
        text: "Uber Ride * Airport Drop\n12/11/2025 → ₹1,250.00 debited\nAvailable Balance → ₹17,170.50",
      }),
    });
    expect(res.status).toBe(201);
  });

  test("TC-TX-03  Sample 3 — messy single-line with Dr + Bal", async () => {
    mockPrisma.transaction.create.mockResolvedValueOnce(makeTxRow({ amount: -2999 }));

    const res = await req("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({
        text: "txn123 2025-12-10 Amazon.in Order #403-1234567-8901234 ₹2,999.00 Dr Bal 14171.50 Shopping",
      }),
    });
    expect(res.status).toBe(201);
  });

  test("TC-TX-04  Low-confidence input returns 400, Prisma NOT called", async () => {
    const res = await req("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({ text: "lorem ipsum dolor sit amet" }),
    });

    expect(res.status).toBe(400);
    const body = await res.json() as { error: string; confidence: number };
    expect(body.error).toMatch(/parse/i);
    expect(mockPrisma.transaction.create).not.toHaveBeenCalled();
  });

  test("TC-TX-05  Empty text returns 400 validation error", async () => {
    const res = await req("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({ text: "" }),
    });
    expect(res.status).toBe(400);
  });

  test("TC-TX-06  Missing text field returns 400 validation error", async () => {
    const res = await req("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  test("TC-TX-07  organizationId in Prisma call comes from session NOT from body", async () => {
    mockPrisma.transaction.create.mockResolvedValueOnce(makeTxRow());

    await req("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({
        text: "Date: 11 Dec 2025\nDescription: Test\nAmount: -100.00",
        organizationId: "attacker-org-999",  // client-supplied — must be ignored
      }),
    });

    const createCall = mockPrisma.transaction.create.mock.calls[0] as [
      { data: { organizationId: string; userId: string } }
    ];
    expect(createCall[0].data.organizationId).toBe(ORG_ID);
    expect(createCall[0].data.organizationId).not.toBe("attacker-org-999");
    expect(createCall[0].data.userId).toBe(USER_ID);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/transactions
// ═════════════════════════════════════════════════════════════════════════════

describe("GET /api/transactions", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-TX-08  Returns org-scoped list with pagination envelope", async () => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce([makeTxRow({ id: "tx-001" }), makeTxRow({ id: "tx-002" })]);

    const res = await req("/api/transactions");
    expect(res.status).toBe(200);
    const body = await res.json() as { transactions: unknown[]; hasMore: boolean; nextCursor: string | null };
    expect(body.transactions).toHaveLength(2);
    expect(body.hasMore).toBe(false);
    expect(body.nextCursor).toBeNull();
  });

  test("TC-TX-09  findMany WHERE always includes organizationId from session", async () => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce([]);

    await req("/api/transactions");

    const findCall = mockPrisma.transaction.findMany.mock.calls[0] as [
      { where: { organizationId: string }; take: number }
    ];
    expect(findCall[0].where.organizationId).toBe(ORG_ID);
  });

  test("TC-TX-10  hasMore=true and nextCursor set when limit+1 rows returned", async () => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce([
      makeTxRow({ id: "tx-a" }), makeTxRow({ id: "tx-b" }), makeTxRow({ id: "tx-c" }),
    ]);

    const res = await req("/api/transactions?limit=2");
    const body = await res.json() as { transactions: Array<{ id: string }>; hasMore: boolean; nextCursor: string };
    expect(body.hasMore).toBe(true);
    expect(body.transactions).toHaveLength(2);
    expect(body.nextCursor).toBe("tx-b");
  });

  test("TC-TX-11  Limit is capped at 100 (take = 101)", async () => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce([]);

    await req("/api/transactions?limit=9999");

    const findCall = mockPrisma.transaction.findMany.mock.calls[0] as [{ take: number }];
    expect(findCall[0].take).toBe(101);
  });

  test("TC-TX-12  Cursor is forwarded to Prisma when provided", async () => {
    mockPrisma.transaction.findMany.mockResolvedValueOnce([]);

    await req("/api/transactions?cursor=clxyz12340000abcde1234567");

    const findCall = mockPrisma.transaction.findMany.mock.calls[0] as [
      { cursor?: { id: string }; skip?: number }
    ];
    expect(findCall[0].cursor).toEqual({ id: "clxyz12340000abcde1234567" });
    expect(findCall[0].skip).toBe(1);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/transactions/:id
// ═════════════════════════════════════════════════════════════════════════════

describe("GET /api/transactions/:id", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-TX-13  Returns 200 with serialised transaction", async () => {
    mockPrisma.transaction.findFirst.mockResolvedValueOnce(makeTxRow());

    const res = await req("/api/transactions/tx-001");
    expect(res.status).toBe(200);
    const body = await res.json() as { transaction: { id: string; amount: number } };
    expect(body.transaction.id).toBe("tx-001");
    expect(typeof body.transaction.amount).toBe("number");
  });

  test("TC-TX-14  findFirst WHERE includes both id and organizationId from session", async () => {
    mockPrisma.transaction.findFirst.mockResolvedValueOnce(null);

    await req("/api/transactions/tx-999");

    const findCall = mockPrisma.transaction.findFirst.mock.calls[0] as [
      { where: { id: string; organizationId: string } }
    ];
    expect(findCall[0].where.id).toBe("tx-999");
    expect(findCall[0].where.organizationId).toBe(ORG_ID);
  });

  test("TC-TX-15  Returns 404 when not found (cross-org or missing)", async () => {
    mockPrisma.transaction.findFirst.mockResolvedValueOnce(null);

    const res = await req("/api/transactions/nonexistent-id");
    expect(res.status).toBe(404);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// DELETE /api/transactions/:id
// ═════════════════════════════════════════════════════════════════════════════

describe("DELETE /api/transactions/:id", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test("TC-TX-16  Returns 200 and deletes matching record", async () => {
    mockPrisma.transaction.deleteMany.mockResolvedValueOnce({ count: 1 });

    const res = await req("/api/transactions/tx-001", { method: "DELETE" });
    expect(res.status).toBe(200);
    const body = await res.json() as { message: string };
    expect(body.message).toMatch(/deleted/i);
  });

  test("TC-TX-17  DELETE WHERE always includes organizationId from session", async () => {
    mockPrisma.transaction.deleteMany.mockResolvedValueOnce({ count: 1 });

    await req("/api/transactions/tx-del", { method: "DELETE" });

    const delCall = mockPrisma.transaction.deleteMany.mock.calls[0] as [
      { where: { id: string; organizationId: string } }
    ];
    expect(delCall[0].where.organizationId).toBe(ORG_ID);
    expect(delCall[0].where.id).toBe("tx-del");
  });

  test("TC-TX-18  Returns 404 when count=0 (cross-org or missing)", async () => {
    mockPrisma.transaction.deleteMany.mockResolvedValueOnce({ count: 0 });

    const res = await req("/api/transactions/tx-other", { method: "DELETE" });
    expect(res.status).toBe(404);
  });
});
