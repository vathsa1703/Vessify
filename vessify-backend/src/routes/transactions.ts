/**
 * =============================================================================
 * src/routes/transactions.ts  —  Vessify Transaction Routes
 * =============================================================================
 *
 * ENDPOINTS
 * ─────────
 *  POST   /api/transactions/extract   Parse and persist a transaction
 *  GET    /api/transactions           List (cursor-paginated, org-scoped)
 *  GET    /api/transactions/:id       Fetch single (org-scoped)
 *  DELETE /api/transactions/:id       Delete single (org-scoped)
 *
 * TENANT ISOLATION GUARANTEES
 * ────────────────────────────
 * Every Prisma query that touches the `transaction` table carries the clause:
 *
 *   organizationId: c.var.activeOrganizationId
 *
 * `activeOrganizationId` is stamped onto `c.var` by `requireAuth` and is
 * sourced exclusively from the server-side session row — see auth.middleware.ts.
 * Client-supplied organizationId fields in the body, path, or query string are
 * NEVER read.  TypeScript strict mode ensures no implicit `any` can smuggle a
 * client value through.
 *
 * For single-resource endpoints (GET /:id, DELETE /:id) we include BOTH `id`
 * AND `organizationId` in the WHERE clause.  This means a user from Org B
 * querying a record owned by Org A gets a 404, not a 403 — we never reveal
 * whether the resource exists.
 *
 * PAGINATION STRATEGY
 * ────────────────────
 * Cursor-based pagination using the `id` (cuid) column:
 *
 *  1. Client sends  GET /api/transactions?limit=10
 *  2. Server fetches limit+1 rows ordered by `createdAt DESC, id DESC`
 *     (secondary sort on id makes the order deterministic for equal timestamps)
 *  3. If rows.length > limit  →  hasMore = true, slice to `limit`, set
 *                                nextCursor = last row's id
 *  4. If rows.length <= limit →  hasMore = false, nextCursor = null
 *  5. Next page: GET /api/transactions?limit=10&cursor=<nextCursor>
 *     Server adds `cursor: { id: cursor }, skip: 1` to the Prisma query
 *
 * This is O(1) in position — unlike OFFSET which degrades with large tables.
 *
 * INDEXES USED
 * ─────────────
 *  @@index([organizationId])          — list query WHERE clause
 *  @@index([organizationId, createdAt]) — list query WHERE + ORDER BY
 *  @@index([userId])                  — not used directly here but available
 *                                       for per-user analytics queries
 *
 * DECIMAL SERIALISATION
 * ─────────────────────
 * Prisma returns `amount` and `balance` as `Prisma.Decimal` (decimal.js)
 * instances.  `JSON.stringify` serialises them as strings by default.
 * `serializeTx()` converts them to JavaScript numbers before the JSON response
 * so the frontend receives standard numeric types.  Financial precision is
 * maintained because our DB stores at most 2 decimal places.
 * =============================================================================
 */

import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { Decimal } from "@prisma/client/runtime/library";
import prisma from "../lib/prisma";
import { parseTransaction } from "../lib/parser";
import { requireAuth, type AppEnv } from "../middleware/auth.middleware";

// ── Confidence threshold (must match spec) ────────────────────────────────────
const CONFIDENCE_THRESHOLD = 0.4;

// ── Zod request schemas ───────────────────────────────────────────────────────

/** POST /extract body */
const ExtractBodySchema = z.object({
  text: z
    .string({ required_error: "text is required" })
    .min(1, "text must not be empty")
    .max(5000, "text must not exceed 5000 characters"),
});

/** GET / query params */
const ListQuerySchema = z.object({
  limit: z
    .string()
    .optional()
    .transform((v) => {
      const n = parseInt(v ?? "10", 10);
      if (isNaN(n) || n < 1) return 10;
      return Math.min(n, 100);
    }),
  cursor: z.string().cuid().optional().or(z.undefined()),
});

// ── Serialisation helper ──────────────────────────────────────────────────────

type TransactionRow = Awaited<
  ReturnType<typeof prisma.transaction.findUniqueOrThrow>
>;

/**
 * Converts Prisma Decimal fields to plain JS numbers for JSON serialisation.
 * Returns a plain object — no Prisma Decimal instances leak to the client.
 */
function serializeTx(tx: TransactionRow) {
  return {
    id:             tx.id,
    userId:         tx.userId,
    organizationId: tx.organizationId,
    rawText:        tx.rawText,
    date:           tx.date.toISOString(),
    description:    tx.description,
    amount:         (tx.amount as unknown as Decimal).toNumber(),
    balance:        tx.balance != null ? (tx.balance as unknown as Decimal).toNumber() : null,
    confidence:     tx.confidence,
    createdAt:      tx.createdAt.toISOString(),
  };
}

// ── Router ────────────────────────────────────────────────────────────────────

export const transactionsRouter = new Hono<AppEnv>();

// =============================================================================
// POST /api/transactions/extract
// =============================================================================
/**
 * Parse raw transaction text and persist it to the database.
 *
 * Request body:  { text: string }
 * Success  201:  { transaction: SerializedTx, confidence: number }
 * Error    400:  validation failure or confidence below threshold
 * Error    401:  not authenticated (requireAuth)
 * Error    403:  no active organization (requireAuth)
 * Error    500:  unexpected DB / parser error
 *
 * Example request:
 *   POST /api/transactions/extract
 *   Content-Type: application/json
 *   Cookie: better-auth.session=<token>
 *   { "text": "Date: 11 Dec 2025\nDescription: STARBUCKS\nAmount: -420.00\nBalance after transaction: 18,420.50" }
 *
 * Example response (201):
 *   {
 *     "transaction": {
 *       "id": "clxyz...",
 *       "date": "2025-12-11T00:00:00.000Z",
 *       "description": "STARBUCKS",
 *       "amount": -420,
 *       "balance": 18420.5,
 *       "confidence": 1,
 *       "createdAt": "2026-06-19T14:00:00.000Z"
 *     },
 *     "confidence": 1
 *   }
 */
transactionsRouter.post(
  "/extract",
  requireAuth,
  zValidator("json", ExtractBodySchema, (result, c) => {
    if (!result.success) {
      return c.json(
        { error: "Invalid request", details: result.error.flatten().fieldErrors },
        400,
      );
    }
    return;
  }),
  async (c) => {
    // Identity comes ONLY from the middleware — never from the request body
    const { userId, activeOrganizationId } = c.var;
    const { text } = c.req.valid("json");

    // ── Parse ────────────────────────────────────────────────────────────────
    const parsed = parseTransaction(text);

    if (parsed.confidence < CONFIDENCE_THRESHOLD) {
      return c.json(
        {
          error: "Could not parse transaction",
          detail: "Text is too ambiguous or unrecognised. Please provide a clearer transaction string.",
          confidence: parsed.confidence,
        },
        400,
      );
    }

    // Parser guarantees these are non-null when confidence >= 0.4,
    // but we assert them explicitly for TypeScript strict mode.
    if (parsed.date === null || parsed.amount === null) {
      return c.json(
        {
          error: "Could not parse transaction",
          detail: "Date or amount could not be extracted.",
          confidence: parsed.confidence,
        },
        400,
      );
    }

    // ── Persist ───────────────────────────────────────────────────────────────
    // organizationId is ALWAYS from the session context — never from the body.
    let transaction: TransactionRow;
    try {
      transaction = await prisma.transaction.create({
        data: {
          userId,
          organizationId: activeOrganizationId,   // ← tenant-safe: session only
          rawText:     parsed.rawText,
          date:        parsed.date,
          description: parsed.description ?? "",
          amount:      parsed.amount,
          balance:     parsed.balance ?? null,
          confidence:  parsed.confidence,
        },
      });
    } catch (err) {
      console.error("[POST /extract] db error:", err);
      return c.json({ error: "Failed to save transaction" }, 500);
    }

    return c.json(
      { transaction: serializeTx(transaction), confidence: parsed.confidence },
      201,
    );
  },
);

// =============================================================================
// GET /api/transactions
// =============================================================================
/**
 * List transactions for the authenticated tenant with cursor pagination.
 *
 * Query params:
 *   limit  — number of records per page (default 10, max 100)
 *   cursor — id of the last record from the previous page
 *
 * Success  200:
 *   {
 *     "transactions": [...],
 *     "hasMore": true,
 *     "nextCursor": "clxyz..."
 *   }
 *
 * Example:
 *   GET /api/transactions?limit=10
 *   GET /api/transactions?limit=10&cursor=clxyz...
 *
 * Indexes:
 *   @@index([organizationId])           — WHERE clause
 *   @@index([organizationId, createdAt]) — WHERE + ORDER BY
 */
transactionsRouter.get(
  "/",
  requireAuth,
  zValidator("query", ListQuerySchema, (result, c) => {
    if (!result.success) {
      return c.json(
        { error: "Invalid query parameters", details: result.error.flatten().fieldErrors },
        400,
      );
    }
    return;
  }),
  async (c) => {
    const { activeOrganizationId } = c.var;
    const { limit, cursor } = c.req.valid("query");

    // Fetch one extra to detect if there is a next page
    let rows: TransactionRow[];
    try {
      rows = await prisma.transaction.findMany({
        where: {
          // ── Tenant isolation: always scoped to the session's org ──────────
          organizationId: activeOrganizationId,
        },
        orderBy: [
          { createdAt: "desc" },
          { id: "desc" },          // secondary sort for deterministic order
        ],
        take: limit + 1,           // fetch one extra for hasMore detection
        ...(cursor != null
          ? { cursor: { id: cursor }, skip: 1 }
          : {}),
      });
    } catch (err) {
      console.error("[GET /transactions] db error:", err);
      return c.json({ error: "Failed to fetch transactions" }, 500);
    }

    const hasMore = rows.length > limit;
    const transactions = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? (transactions.at(-1)?.id ?? null) : null;

    return c.json({
      transactions: transactions.map(serializeTx),
      hasMore,
      nextCursor,
    });
  },
);

// =============================================================================
// GET /api/transactions/:id
// =============================================================================
/**
 * Fetch a single transaction by id.
 *
 * Both `id` AND `organizationId` are in the WHERE clause — a user from
 * Org B asking for Org A's record receives 404, not 403.
 * This prevents existence disclosure (IDOR mitigation).
 *
 * Success  200:  { transaction: SerializedTx }
 * Error    404:  not found or belongs to a different org
 *
 * Example:
 *   GET /api/transactions/clxyz...
 */
transactionsRouter.get("/:id", requireAuth, async (c) => {
  const { activeOrganizationId } = c.var;
  const { id } = c.req.param();

  let transaction: TransactionRow | null;
  try {
    transaction = await prisma.transaction.findFirst({
      where: {
        id,
        // ── Dual-key isolation: org mismatch → null → 404 ──────────────────
        // findFirst (not findUnique) is required because organizationId is not
        // a unique constraint — Prisma's WhereUniqueInput only accepts unique fields.
        organizationId: activeOrganizationId,
      },
    });
  } catch (err) {
    console.error("[GET /transactions/:id] db error:", err);
    return c.json({ error: "Failed to fetch transaction" }, 500);
  }

  if (transaction === null) {
    // Return 404 regardless of whether the id exists in another org.
    // Never return 403 here — that would confirm the record exists.
    return c.json({ error: "Transaction not found" }, 404);
  }

  return c.json({ transaction: serializeTx(transaction) });
});

// =============================================================================
// DELETE /api/transactions/:id
// =============================================================================
/**
 * Delete a single transaction.
 *
 * Same dual-key WHERE pattern as GET /:id — org mismatch results in 404.
 * Uses `deleteMany` instead of `delete` so Prisma does not throw when the
 * record is not found (avoiding a separate existence check round-trip).
 *
 * Success  200:  { message: "Transaction deleted" }
 * Error    404:  not found or belongs to a different org
 *
 * Example:
 *   DELETE /api/transactions/clxyz...
 */
transactionsRouter.delete("/:id", requireAuth, async (c) => {
  const { activeOrganizationId } = c.var;
  const { id } = c.req.param();

  try {
    const result = await prisma.transaction.deleteMany({
      where: {
        id,
        // ── Dual-key isolation ───────────────────────────────────────────────
        organizationId: activeOrganizationId,
      },
    });
    if (result.count === 0) {
      // count = 0 means either the id doesn't exist OR it belongs to another org.
      // We deliberately do not distinguish between these cases.
      return c.json({ error: "Transaction not found" }, 404);
    }
  } catch (err) {
    console.error("[DELETE /transactions/:id] db error:", err);
    return c.json({ error: "Failed to delete transaction" }, 500);
  }

  return c.json({ message: "Transaction deleted" });
});
