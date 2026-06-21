"use client";

import { useState, type FormEvent } from "react";
import { transactionsApi, type SerializedTransaction, ApiError } from "@/lib/api";

const SAMPLES = [
  `Date: 11 Dec 2025\nDescription: STARBUCKS COFFEE MUMBAI\nAmount: -420.00\nBalance after transaction: 18,420.50`,
  `Uber Ride * Airport Drop\n12/11/2025 → ₹1,250.00 debited\nAvailable Balance → ₹17,170.50`,
  `txn123 2025-12-10 Amazon.in Order #403-1234567-8901234 ₹2,999.00 Dr Bal 14171.50 Shopping`,
];

interface Props {
  onExtracted: (tx: SerializedTransaction) => void;
}

export default function ParseForm({ onExtracted }: Props) {
  const [text, setText]       = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [success, setSuccess] = useState<{ confidence: number } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      const res = await transactionsApi.extract(text);
      setSuccess({ confidence: res.confidence });
      onExtracted(res.transaction);
      setText("");
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message + (err.detail ? ` — ${err.detail}` : ""));
      } else {
        setError("An unexpected error occurred.");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h2 className="section-title">Parse Transaction</h2>
          <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "4px" }}>
            Paste any bank SMS, email, or statement text
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          {SAMPLES.map((s, i) => (
            <button key={i} type="button" className="btn btn-ghost btn-sm"
              onClick={() => { setText(s); setError(null); setSuccess(null); }}>
              Sample {i + 1}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
        <div>
          <label className="label" htmlFor="txn-text">Raw transaction text</label>
          <textarea
            id="txn-text"
            className="input"
            placeholder={"Date: 11 Dec 2025\nDescription: STARBUCKS\nAmount: -420.00"}
            value={text}
            onChange={e => setText(e.target.value)}
            required
            rows={5}
          />
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            <span>⚠</span>
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="alert alert-success" role="status">
            <span>✓</span>
            <span>
              Parsed successfully!{" "}
              <span style={{ opacity: 0.8 }}>
                Confidence: {(success.confidence * 100).toFixed(0)}%
              </span>
              <div className="confidence-bar" style={{ marginTop: "6px", width: "100%" }}>
                <div className="confidence-bar-fill" style={{ width: `${success.confidence * 100}%` }} />
              </div>
            </span>
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={loading || !text.trim()}>
          {loading ? <><span className="spinner" />Parsing…</> : "Extract & Save"}
        </button>
      </form>
    </div>
  );
}
