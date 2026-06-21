"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { signUp } from "@/lib/auth-client";

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName]         = useState("");
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [error, setError]       = useState<string | null>(null);
  const [loading, setLoading]   = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const result = await signUp.email({ name, email, password });
      if (result.error) throw new Error(result.error.message ?? "Registration failed");
      router.push("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Registration failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: "24px" }}>
      <div style={{ width: "100%", maxWidth: "420px" }}>
        <div style={{ textAlign: "center", marginBottom: "40px" }}>
          <div style={{
            width: "56px", height: "56px", borderRadius: "16px", margin: "0 auto 16px",
            background: "linear-gradient(135deg, #6366f1, #818cf8)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: "26px", boxShadow: "0 0 32px rgba(99,102,241,0.45)",
          }}>💸</div>
          <h1 style={{ fontSize: "26px", fontWeight: 800, letterSpacing: "-0.02em", marginBottom: "6px" }}>
            Create your account
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px" }}>
            Start parsing transactions in seconds
          </p>
        </div>

        <form className="card" onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          {error && (
            <div className="alert alert-error" role="alert">
              <span>⚠</span> {error}
            </div>
          )}

          <div>
            <label className="label" htmlFor="name">Full name</label>
            <input id="name" type="text" className="input" placeholder="Jane Doe"
              value={name} onChange={e => setName(e.target.value)} required autoComplete="name" />
          </div>

          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" type="email" className="input" placeholder="you@example.com"
              value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email" />
          </div>

          <div>
            <label className="label" htmlFor="password">Password <span style={{color:"var(--text-muted)",fontWeight:400}}>(min 8 chars)</span></label>
            <input id="password" type="password" className="input" placeholder="••••••••"
              value={password} onChange={e => setPassword(e.target.value)}
              required minLength={8} autoComplete="new-password" />
          </div>

          <button type="submit" className="btn btn-primary" disabled={loading} style={{ marginTop: "4px" }}>
            {loading ? <><span className="spinner" />Creating account…</> : "Create account"}
          </button>

          <p style={{ textAlign: "center", fontSize: "13px", color: "var(--text-secondary)" }}>
            Already have an account?{" "}
            <Link href="/login" style={{ color: "var(--accent-bright)", fontWeight: 600, textDecoration: "none" }}>
              Sign in
            </Link>
          </p>
        </form>
      </div>
    </main>
  );
}
