/**
 * lib/api.ts  —  Typed API client for the Vessify backend
 *
 * All fetch calls:
 *  - include credentials (HttpOnly session cookie forwarded automatically)
 *  - target NEXT_PUBLIC_BACKEND_URL
 *  - return typed response objects or throw ApiError
 */

const BASE = process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:4000";

// ── Types ─────────────────────────────────────────────────────────────────────

export type SerializedTransaction = {
  id: string;
  userId: string;
  organizationId: string;
  rawText: string;
  date: string;        // ISO string
  description: string;
  amount: number;
  balance: number | null;
  confidence: number;
  createdAt: string;   // ISO string
};

export type ExtractResponse = {
  transaction: SerializedTransaction;
  confidence: number;
};

export type ListResponse = {
  transactions: SerializedTransaction[];
  hasMore: boolean;
  nextCursor: string | null;
};

// ── Error type ────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly detail?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// ── Core fetch wrapper ────────────────────────────────────────────────────────

async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: "include",   // always send the HttpOnly session cookie
    headers: {
      "Content-Type": "application/json",
      ...init.headers,
    },
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let detail: string | undefined;
    try {
      const body = (await res.json()) as { error?: string; detail?: string };
      if (body.error) message = body.error;
      if (body.detail) detail = body.detail;
    } catch {
      // body was not JSON — use generic message
    }
    throw new ApiError(res.status, message, detail);
  }

  return res.json() as Promise<T>;
}

// ── Transactions API ──────────────────────────────────────────────────────────

export const transactionsApi = {
  /**
   * POST /api/transactions/extract
   * Parse raw text and persist as a transaction.
   */
  extract(text: string): Promise<ExtractResponse> {
    return apiFetch<ExtractResponse>("/api/transactions/extract", {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  },

  /**
   * GET /api/transactions
   * Cursor-paginated list scoped to the active org.
   */
  list(params?: { limit?: number; cursor?: string }): Promise<ListResponse> {
    const qs = new URLSearchParams();
    if (params?.limit)  qs.set("limit", String(params.limit));
    if (params?.cursor) qs.set("cursor", params.cursor);
    const query = qs.toString() ? `?${qs.toString()}` : "";
    return apiFetch<ListResponse>(`/api/transactions${query}`);
  },

  /**
   * DELETE /api/transactions/:id
   */
  delete(id: string): Promise<{ message: string }> {
    return apiFetch<{ message: string }>(`/api/transactions/${id}`, {
      method: "DELETE",
    });
  },
};
