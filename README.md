# Vessify — Transaction Parser Platform

> A production-grade, multi-tenant transaction parsing API built as an internship assignment.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Database Schema](#2-database-schema)
3. [Multi-Tenancy Design](#3-multi-tenancy-design)
4. [Authentication Flow](#4-authentication-flow)
5. [Parser Design](#5-parser-design)
6. [Local Setup](#6-local-setup)
7. [Environment Variables](#7-environment-variables)
8. [Running Tests](#8-running-tests)
9. [Example API Requests](#9-example-api-requests)
10. [Assumptions and Trade-offs](#10-assumptions-and-trade-offs)

---

## 1. Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│  Browser / API Client                                           │
│  (Next.js 16 App Router)                                        │
└────────────────────────┬────────────────────────────────────────┘
                         │  HTTPS + HttpOnly session cookie
                         ▼
┌─────────────────────────────────────────────────────────────────┐
│  Hono Backend  (Node.js / Bun, port 4000)                       │
│                                                                 │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐  │
│  │ Better Auth  │  │  requireAuth │  │  transactionsRouter  │  │
│  │  /api/auth/* │  │  middleware  │  │  POST /extract       │  │
│  │              │  │  ──────────  │  │  GET  /              │  │
│  │ email/pwd    │  │  validates   │  │  GET  /:id           │  │
│  │ org plugin   │  │  session,    │  │  DELETE /:id         │  │
│  │ db hooks     │  │  injects     │  │                      │  │
│  └──────────────┘  │  userId,     │  └──────────────────────┘  │
│                    │  orgId       │                             │
│                    └──────────────┘                             │
│                                                                 │
│  ┌──────────────────────┐  ┌──────────────────────────────┐    │
│  │  parser.ts           │  │  Prisma ORM                  │    │
│  │  multi-pass regex    │  │  PostgreSQL                  │    │
│  │  cascade             │  │  Decimal(12,2) amounts       │    │
│  └──────────────────────┘  └──────────────────────────────┘    │
└─────────────────────────────────────────────────────────────────┘
```

**Tech stack:**

| Layer       | Technology                        |
|-------------|-----------------------------------|
| Backend     | Hono 4 + TypeScript (strict mode) |
| Database    | PostgreSQL 15 via Prisma ORM      |
| Auth        | Better Auth + organization plugin |
| Frontend    | Next.js 16 App Router             |
| Styling     | Vanilla CSS (custom design system)|
| Runtime     | Bun (backend) / Node.js (frontend)|
| Testing     | Jest + ts-jest                    |

---

## 2. Database Schema

### Core Better Auth tables
| Table        | Purpose                                          |
|--------------|--------------------------------------------------|
| `User`       | Registered users                                 |
| `Account`    | OAuth / credential provider accounts             |
| `Session`    | Server-side sessions with `activeOrganizationId` |

### Multi-tenancy tables
| Table          | Purpose                                        |
|----------------|------------------------------------------------|
| `Organization` | Tenant container — one created per user        |
| `Member`       | Join table: `userId + organizationId + role`   |

### Business table
| Table         | Column         | Type              | Notes                          |
|---------------|----------------|-------------------|--------------------------------|
| `Transaction` | `amount`       | `Decimal(12,2)`   | Never `Float` — exact precision|
|               | `balance`      | `Decimal(12,2)?`  | Optional running balance       |
|               | `organizationId` | `String`        | **Always** from session        |
|               | `confidence`   | `Float`           | 0.0–1.0 parser score           |

**Indexes:**
```sql
@@index([organizationId])             -- WHERE clause on list
@@index([organizationId, createdAt])  -- WHERE + ORDER BY on list
@@index([userId])                     -- per-user analytics
```

---

## 3. Multi-Tenancy Design

Vessify uses **implicit tenancy** — every user gets exactly one private organization, created automatically at registration. The organization ID never appears in URLs or request bodies.

```
User registers
     │
     ▼ databaseHooks.user.create.after
Prisma creates Organization { slug: "jane-example-com-<id-suffix>" }
Prisma creates Member { userId, organizationId, role: "owner" }
     │
     ▼ databaseHooks.session.create.after
Prisma stamps session.activeOrganizationId = org.id
     │
     ▼ Every API request
requireAuth reads session → c.var.activeOrganizationId
Every Prisma query: WHERE organizationId = c.var.activeOrganizationId
```

**Isolation guarantee:** `c.var.activeOrganizationId` is a `readonly string` set by the middleware from the server-side session row. It is physically impossible for a client to supply a different value — no request field is ever read for this purpose.

---

## 4. Authentication Flow

```
Client                    Hono                   Better Auth           PostgreSQL
  │                         │                         │                    │
  │── POST /api/auth/sign-up/email ──►              │                    │
  │       { email, password, name }                 │                    │
  │                         │──── betterAuth ───────►│                    │
  │                         │                    hash pwd                 │
  │                         │                    INSERT User ────────────►│
  │                         │                    databaseHooks           │
  │                         │                    .user.create.after      │
  │                         │                    INSERT Organization ─────►│
  │                         │                    INSERT Member ──────────►│
  │                         │                    INSERT Session ──────────►│
  │                         │                    .session.create.after   │
  │                         │                    UPDATE Session           │
  │                         │                    SET activeOrganizationId│
  │◄─── 200 Set-Cookie: better-auth.session_token ──│                    │
  │                         │                         │                    │
  │── GET /api/transactions ──►                      │                    │
  │    Cookie: session_token                         │                    │
  │                         │── getSession() ────────►│                    │
  │                         │◄─ { user, session } ───│                    │
  │                         │   session.activeOrganizationId = "org-xxx"  │
  │                         │── SELECT * FROM Transaction                 │
  │                         │   WHERE organizationId = "org-xxx" ────────►│
  │◄─── 200 { transactions } ─│                      │                    │
```

Session cookie is:
- **HttpOnly** — not accessible from JavaScript
- **Signed** with `BETTER_AUTH_SECRET` — cannot be forged
- **7 days** expiry — rotated on every request

---

## 5. Parser Design

The parser (`src/lib/parser.ts`) uses a **multi-pass cascade**:

```
text
 │
 ├─► Pass 1: Date    ISO 8601 → "DD Mon YYYY" label → DD/MM/YYYY
 │           Calendar validation (Feb 30 → null)
 │
 ├─► Pass 2: Balance Extracted BEFORE amount to avoid confusion
 │           BALANCE_AFTER | BALANCE_AVAIL | BALANCE_BAL
 │
 ├─► Pass 3: Amount  Label → Currency-prefix → Conservative generic
 │           Generic excludes: years, 7+ digit IDs, hash-prefixed tokens
 │
 ├─► Pass 4: Sign    DEBIT/DR → negative │ CREDIT/CR → positive
 │
 ├─► Pass 5: Description  Residual text after stripping known tokens
 │           ONLY set when at least one structured field (date/amount/balance) found
 │
 └─► Pass 6: Confidence  Additive formula:
             base        0.40
             date      + 0.15
             amount    + 0.25  ← highest weight
             desc      + 0.10
             balance   + 0.10
             max       = 1.00
```

**Supported formats:**

| Format | Example |
|--------|---------|
| Structured label | `Date: 11 Dec 2025\nDescription: STARBUCKS\nAmount: -420.00` |
| SMS natural-lang | `Uber Ride * Airport Drop\n12/11/2025 → ₹1,250.00 debited` |
| Messy single-line | `txn123 2025-12-10 Amazon.in ₹2,999.00 Dr Bal 14171.50` |

**Rejection threshold:** `confidence < 0.40` → HTTP 400

---

## 6. Local Setup

### Prerequisites

- Node.js ≥ 20, Bun ≥ 1.1, PostgreSQL 15
- `npm` (or Bun) available globally

### 1. Clone and install

```bash
git clone <repo-url>
cd Internship

# Backend
cd vessify-backend
cp .env.example .env   # fill in your values
npm install            # or: bun install

# Frontend
cd ../vessify-frontend
cp .env.example .env.local
npm install
```

### 2. Database setup

```bash
cd vessify-backend

# Push schema to your PostgreSQL instance
npm run db:push

# (Optional) open Prisma Studio
npm run db:studio
```

### 3. Run backend

```bash
cd vessify-backend
bun run dev
# → 🚀  Vessify backend listening on http://localhost:4000
```

### 4. Run frontend

```bash
cd vessify-frontend
npm run dev
# → http://localhost:3000
```

### 5. Register and log in

Open `http://localhost:3000/register`, create an account, and you will be redirected to the dashboard automatically.

---

## 7. Environment Variables

### `vessify-backend/.env`

| Variable              | Required | Description                                      |
|-----------------------|----------|--------------------------------------------------|
| `DATABASE_URL`        | ✅        | PostgreSQL connection string                     |
| `BETTER_AUTH_SECRET`  | ✅        | 32-byte base64 secret (`openssl rand -base64 32`)|
| `BETTER_AUTH_URL`     | ✅        | Backend base URL (e.g. `http://localhost:4000`)  |
| `FRONTEND_URL`        | ✅        | Frontend URL for CORS (e.g. `http://localhost:3000`) |
| `PORT`                | ❌        | Override listen port (default: 4000)             |

### `vessify-frontend/.env.local`

| Variable                   | Required | Description                             |
|----------------------------|----------|-----------------------------------------|
| `NEXT_PUBLIC_BACKEND_URL`  | ✅        | Backend URL visible to the browser      |

---

## 8. Running Tests

```bash
cd vessify-backend

# Run all tests
npm test

# Run with coverage report
npm test -- --coverage

# Run a specific suite
npm test -- --testPathPattern=parser
npm test -- --testPathPattern=security
npm test -- --testPathPattern=auth
npm test -- --testPathPattern=transactions
```

### Test suites

| File                        | Tests | Coverage target |
|-----------------------------|-------|-----------------|
| `tests/parser.test.ts`      | 39    | ≥ 95%           |
| `tests/auth.test.ts`        | 8     | ≥ 80%           |
| `tests/transactions.test.ts`| 18    | ≥ 85%           |
| `tests/security.test.ts`    | 14    | ≥ 90%           |
| **Total**                   | **79**| **≥ 85%**       |

---

## 9. Example API Requests

### Register

```bash
curl -X POST http://localhost:4000/api/auth/sign-up/email \
  -H "Content-Type: application/json" \
  -d '{"email":"jane@example.com","password":"password123","name":"Jane"}'
```

### Login

```bash
curl -c cookies.txt -X POST http://localhost:4000/api/auth/sign-in/email \
  -H "Content-Type: application/json" \
  -d '{"email":"jane@example.com","password":"password123"}'
```

### Extract transaction (Sample 1)

```bash
curl -b cookies.txt -X POST http://localhost:4000/api/transactions/extract \
  -H "Content-Type: application/json" \
  -d '{
    "text": "Date: 11 Dec 2025\nDescription: STARBUCKS COFFEE MUMBAI\nAmount: -420.00\nBalance after transaction: 18,420.50"
  }'
```

**Response (201):**
```json
{
  "transaction": {
    "id": "clxyz...",
    "date": "2025-12-11T00:00:00.000Z",
    "description": "STARBUCKS COFFEE MUMBAI",
    "amount": -420,
    "balance": 18420.5,
    "confidence": 1
  },
  "confidence": 1
}
```

### Extract transaction (Sample 2)

```bash
curl -b cookies.txt -X POST http://localhost:4000/api/transactions/extract \
  -H "Content-Type: application/json" \
  -d '{
    "text": "Uber Ride * Airport Drop\n12/11/2025 → ₹1,250.00 debited\nAvailable Balance → ₹17,170.50"
  }'
```

### Extract transaction (Sample 3)

```bash
curl -b cookies.txt -X POST http://localhost:4000/api/transactions/extract \
  -H "Content-Type: application/json" \
  -d '{
    "text": "txn123 2025-12-10 Amazon.in Order #403-1234567-8901234 ₹2,999.00 Dr Bal 14171.50 Shopping"
  }'
```

### List transactions (paginated)

```bash
curl -b cookies.txt "http://localhost:4000/api/transactions?limit=10"
curl -b cookies.txt "http://localhost:4000/api/transactions?limit=10&cursor=<nextCursor>"
```

### Delete transaction

```bash
curl -b cookies.txt -X DELETE http://localhost:4000/api/transactions/<id>
```

---

## 10. Assumptions and Trade-offs

### Assumptions

1. **Single organization per user.** The databaseHook creates exactly one org per registration. There is no UI to create additional orgs, though Better Auth's organization plugin supports it.
2. **English-language SMS/bank formats only.** The parser regex patterns target Indian/UK/US bank SMS patterns. Non-Latin scripts are not supported.
3. **Two decimal places max.** `Decimal(12,2)` covers amounts up to ₹9,999,999,999.99.
4. **Bun runtime for backend.** The dev script uses `bun --hot`. The code is also compatible with Node.js (ESM mode).
5. **PostgreSQL only.** The Prisma adapter is configured for `postgresql`. Switching to MySQL would require schema changes (`@db.Decimal` behaviour differs).

### Known Limitations

| # | Limitation | Mitigation / Future Work |
|---|-----------|--------------------------|
| 1 | `amount` is stored as `Decimal` but serialised to `number` in the API response. JavaScript `number` has 53-bit precision — safe for 2 d.p. amounts up to ~4 quadrillion, but not for arbitrary precision | Return amounts as strings in a future API version |
| 2 | No rate limiting on `POST /extract` | Add `hono/rate-limiter` with a Redis store |
| 3 | `databaseHooks.session.create.after` runs a `findFirst` + `update` on every login — two extra queries | Cache the org ID in a Redis session store to reduce DB load |
| 4 | AMOUNT_GENERIC regex may still pick up unexpected numbers in highly unstructured text | Require a currency symbol or label for generic text; raise the confidence threshold |
| 5 | No pagination on organisations — user is always in their single auto-created org | Expose org-switch API when multi-org is needed |
| 6 | Next.js middleware reads the cookie by name (`better-auth.session_token`) — if Better Auth changes the cookie name, the middleware breaks | Make the cookie name a shared constant |
| 7 | No email verification enforced | Set `emailAndPassword.requireEmailVerification: true` in auth.ts |
| 8 | DELETE is permanent — no soft delete / audit trail | Add `deletedAt DateTime?` and filter queries accordingly |

### Production-Readiness Assessment

| Category              | Score | Notes |
|-----------------------|-------|-------|
| **Security**          | 9/10  | Tenant isolation enforced at every DB query; session-only orgId; HttpOnly cookies; no info leakage on 404 |
| **Type Safety**       | 9/10  | Strict TS everywhere; zero `any`; Zod validation on all inputs |
| **Parser Accuracy**   | 8/10  | All 3 samples pass; edge cases handled; calendar validation; ID filtering |
| **Test Coverage**     | 8/10  | 79 tests across 4 suites; security, isolation, pagination all covered |
| **Scalability**       | 6/10  | Cursor pagination scales; no caching layer; no connection pooling (add PgBouncer) |
| **Observability**     | 5/10  | Console logging only; no structured logs / tracing / metrics |
| **Resilience**        | 6/10  | Error boundaries present; no retry logic; no circuit breakers |
| **Overall**           | **7.3/10** | Production-capable for a single-region deployment. Add caching, structured logging, and rate limiting before high-traffic use. |
