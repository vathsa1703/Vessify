"use client";

import { useState, useCallback } from "react";
import { transactionsApi, type SerializedTransaction, ApiError } from "@/lib/api";

interface Props {
  initialTransactions: SerializedTransaction[];
  initialHasMore: boolean;
  initialNextCursor: string | null;
}

function formatAmount(amount: number): string {
  const abs = Math.abs(amount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return amount < 0 ? `−₹${abs}` : `+₹${abs}`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export default function TransactionTable({ initialTransactions, initialHasMore, initialNextCursor }: Props) {
  const [transactions, setTransactions] = useState<SerializedTransaction[]>(initialTransactions);
  const [hasMore, setHasMore]           = useState(initialHasMore);
  const [cursor, setCursor]             = useState<string | null>(initialNextCursor);
  const [loadingMore, setLoadingMore]   = useState(false);
  const [deletingId, setDeletingId]     = useState<string | null>(null);
  const [error, setError]               = useState<string | null>(null);

  const loadMore = useCallback(async () => {
    if (!hasMore || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await transactionsApi.list({ limit: 10, cursor: cursor ?? undefined });
      setTransactions(prev => [...prev, ...res.transactions]);
      setHasMore(res.hasMore);
      setCursor(res.nextCursor);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load more");
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loadingMore, cursor]);

  const handleDelete = useCallback(async (id: string) => {
    if (!confirm("Delete this transaction?")) return;
    setDeletingId(id);
    setError(null);
    try {
      await transactionsApi.delete(id);
      setTransactions(prev => prev.filter(t => t.id !== id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to delete");
    } finally {
      setDeletingId(null);
    }
  }, []);

  if (transactions.length === 0) {
    return (
      <div className="card" style={{ textAlign: "center", padding: "48px 24px", color: "var(--text-muted)" }}>
        <div style={{ fontSize: "40px", marginBottom: "12px" }}>🧾</div>
        <p style={{ fontSize: "15px", fontWeight: 500 }}>No transactions yet</p>
        <p style={{ fontSize: "13px", marginTop: "4px" }}>Parse your first transaction above to see it here.</p>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {error && <div className="alert alert-error"><span>⚠</span> {error}</div>}

      <div className="card" style={{ padding: "0", overflow: "hidden" }}>
        <div style={{ padding: "20px 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h2 className="section-title" style={{ fontSize: "18px" }}>Transactions</h2>
          <span style={{ fontSize: "13px", color: "var(--text-muted)" }}>{transactions.length} record{transactions.length !== 1 ? "s" : ""}</span>
        </div>

        <div className="table-wrapper">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th style={{ textAlign: "right" }}>Amount</th>
                <th style={{ textAlign: "right" }}>Balance</th>
                <th>Confidence</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {transactions.map(tx => (
                <tr key={tx.id}>
                  <td style={{ color: "var(--text-secondary)", whiteSpace: "nowrap", fontSize: "13px" }}>
                    {formatDate(tx.date)}
                  </td>
                  <td style={{ maxWidth: "260px" }}>
                    <span style={{ fontWeight: 500, display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {tx.description || <em style={{ color: "var(--text-muted)" }}>—</em>}
                    </span>
                  </td>
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    <span className={tx.amount < 0 ? "amount-debit" : "amount-credit"}>
                      {formatAmount(tx.amount)}
                    </span>
                  </td>
                  <td style={{ textAlign: "right", color: "var(--text-secondary)", fontSize: "13px", whiteSpace: "nowrap" }}>
                    {tx.balance != null ? `₹${tx.balance.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` : "—"}
                  </td>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <div className="confidence-bar" style={{ width: "60px" }}>
                        <div className="confidence-bar-fill" style={{ width: `${tx.confidence * 100}%` }} />
                      </div>
                      <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                        {(tx.confidence * 100).toFixed(0)}%
                      </span>
                    </div>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => handleDelete(tx.id)}
                      disabled={deletingId === tx.id}
                      aria-label={`Delete transaction ${tx.id}`}
                    >
                      {deletingId === tx.id ? <span className="spinner" style={{ width: "14px", height: "14px" }} /> : "Delete"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {hasMore && (
          <div style={{ padding: "16px 24px", borderTop: "1px solid var(--border)", textAlign: "center" }}>
            <button className="btn btn-ghost" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? <><span className="spinner" />Loading…</> : "Load more"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
