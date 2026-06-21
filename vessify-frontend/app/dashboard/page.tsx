"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession, signOut } from "@/lib/auth-client";
import { transactionsApi, type SerializedTransaction, type ListResponse } from "@/lib/api";
import ParseForm from "@/components/ParseForm";
import TransactionTable from "@/components/TransactionTable";

/**
 * Dashboard — client component that:
 * 1. Reads session from Better Auth (redirects to /login if none)
 * 2. Loads initial transaction page server-side via useEffect on mount
 * 3. Renders ParseForm + TransactionTable side-by-side on wider screens
 */
export default function DashboardPage() {
  const router                          = useRouter();
  const { data: session, isPending }    = useSession();
  const [txData, setTxData]             = useState<ListResponse | null>(null);
  const [loadingTx, setLoadingTx]       = useState(false);
  const [txError, setTxError]           = useState<string | null>(null);
  const [newTxs, setNewTxs]             = useState<SerializedTransaction[]>([]);

  // Redirect unauthenticated users
  if (!isPending && !session) {
    router.replace("/login");
    return null;
  }

  async function loadTransactions() {
    if (loadingTx) return;
    setLoadingTx(true);
    setTxError(null);
    try {
      const res = await transactionsApi.list({ limit: 10 });
      setTxData(res);
    } catch {
      setTxError("Failed to load transactions");
    } finally {
      setLoadingTx(false);
    }
  }

  // Load on first render after auth confirmed
  if (!isPending && session && txData === null && !loadingTx && !txError) {
    void loadTransactions();
  }

  function handleExtracted(tx: SerializedTransaction) {
    setNewTxs(prev => [tx, ...prev]);
  }

  const allTransactions = [...newTxs, ...(txData?.transactions ?? [])];

  return (
    <div style={{ minHeight: "100dvh" }}>
      {/* ── Navbar ─────────────────────────────────────────────────────── */}
      <nav style={{
        borderBottom: "1px solid var(--border)", background: "rgba(17,19,24,0.85)",
        backdropFilter: "blur(12px)", position: "sticky", top: 0, zIndex: 50,
      }}>
        <div className="page-container" style={{ height: "60px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <span style={{ fontSize: "22px" }}>💸</span>
            <span style={{ fontWeight: 700, fontSize: "17px", letterSpacing: "-0.01em" }}>Vessify</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
            {session && (
              <span style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                {session.user.email}
              </span>
            )}
            <button className="btn btn-ghost btn-sm" onClick={async () => {
              await signOut();
              router.replace("/login");
            }}>
              Sign out
            </button>
          </div>
        </div>
      </nav>

      {/* ── Main content ───────────────────────────────────────────────── */}
      <div className="page-container" style={{ paddingTop: "40px", paddingBottom: "60px" }}>
        {/* Header */}
        <div style={{ marginBottom: "32px" }}>
          <h1 style={{ fontSize: "32px", fontWeight: 800, letterSpacing: "-0.03em", background: "linear-gradient(135deg, #f1f5f9, #818cf8)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
            Transaction Dashboard
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "15px", marginTop: "6px" }}>
            Parse and manage your financial transactions — powered by multi-tenant isolation.
          </p>
        </div>

        {/* Stats strip */}
        {allTransactions.length > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "16px", marginBottom: "32px" }}>
            {[
              { label: "Total", value: allTransactions.length, suffix: " txns", color: "var(--accent-bright)" },
              {
                label: "Total Debits",
                value: `₹${Math.abs(allTransactions.filter(t => t.amount < 0).reduce((s, t) => s + t.amount, 0)).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`,
                suffix: "", color: "var(--danger)"
              },
              {
                label: "Total Credits",
                value: `₹${allTransactions.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`,
                suffix: "", color: "var(--success)"
              },
            ].map(stat => (
              <div key={stat.label} className="card" style={{ padding: "18px 20px" }}>
                <p style={{ fontSize: "12px", color: "var(--text-muted)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>{stat.label}</p>
                <p style={{ fontSize: "22px", fontWeight: 700, color: stat.color, marginTop: "6px" }}>
                  {stat.value}{stat.suffix}
                </p>
              </div>
            ))}
          </div>
        )}

        {isPending ? (
          <div style={{ display: "flex", justifyContent: "center", padding: "60px" }}>
            <span className="spinner" style={{ width: "32px", height: "32px", borderWidth: "3px" }} />
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "28px" }}>
            <ParseForm onExtracted={handleExtracted} />

            {loadingTx && (
              <div style={{ display: "flex", justifyContent: "center", padding: "32px" }}>
                <span className="spinner" style={{ width: "24px", height: "24px" }} />
              </div>
            )}

            {txError && <div className="alert alert-error"><span>⚠</span> {txError}</div>}

            {!loadingTx && (
              <TransactionTable
                initialTransactions={allTransactions}
                initialHasMore={txData?.hasMore ?? false}
                initialNextCursor={txData?.nextCursor ?? null}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
