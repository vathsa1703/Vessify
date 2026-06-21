# Vessify Backend

The Vessify backend is a multi-tenant expense and transaction extraction service. It parses raw SMS and email transaction messages into structured data and securely stores them in a multi-tenant database.

## Architecture Overview

- **Framework:** [Hono](https://hono.dev) (running on Node.js)
- **Database:** PostgreSQL (accessed via Prisma ORM)
- **Authentication:** [Better Auth](https://better-auth.com)
- **Validation:** Zod
- **Testing:** Jest

## Database Schema & Multi-Tenancy

Vessify uses a **SaaS multi-tenant** architecture.
- **Organization:** The primary tenant boundary. Each transaction belongs to one organization.
- **User:** Users can belong to multiple organizations via the `Member` join table (provided by Better Auth's organization plugin).
- **Session:** Each user session tracks an `activeOrganizationId`.

**Tenant Isolation Design:**
Tenant isolation is enforced strictly at the route level via the `requireAuth` middleware.
1. The middleware reads the session token and fetches the current session.
2. It verifies the session has an `activeOrganizationId`.
3. It passes `activeOrganizationId` into the Hono context (`c.var`).
4. All Prisma queries *must* include `organizationId: c.var.activeOrganizationId` in their `where` clause.
5. Organization IDs supplied by clients in request bodies or query parameters are *ignored*.

## Authentication Flow

Authentication is fully handled by Better Auth using server-side cookies.
1. User registers/logs in via Better Auth endpoints (`/api/auth/*`).
2. A database hook intercepts user creation to automatically provision a default Organization.
3. Another database hook intercepts session creation to default the `activeOrganizationId` to the user's primary organization.
4. Subsequent requests to protected routes (`/api/transactions/*`) include the `better-auth.session_token` cookie.
5. The `requireAuth` middleware validates the token against the database before proceeding.

## Parser Design

The transaction parser (`src/lib/parser.ts`) extracts the date, amount, description, and balance from unstructured bank/SMS text.
It relies on a cascade of Regular Expressions targeting common formats:
- **Labelled Format:** Structured `Key: Value` format.
- **Currency Format:** Extracts amounts prefixed with common currency symbols (₹, $, £, etc.).
- **Generic Format:** Fallback extraction.

It features:
- **Confidence Scoring:** Calculates a confidence score (0.0 to 1.0) based on how many fields were successfully extracted. Amounts contribute heavily (+0.25).
- **Debit/Credit Inference:** Normalizes amounts based on keywords (e.g. "debited", "Dr", "credited", "Cr"). Debits are negative, credits are positive.

## Local Setup

### Prerequisites
- Node.js (v20+)
- PostgreSQL (running locally or via Docker)

### Installation

1. Install dependencies:
   ```bash
   npm install
   ```

2. Environment Variables:
   Copy `.env.example` to `.env` and fill in the values.
   ```bash
   cp .env.example .env
   ```

3. Database Setup:
   ```bash
   npx prisma db push
   npx prisma generate
   ```

4. Start Development Server:
   ```bash
   npm run dev
   ```
   The server will run on `http://localhost:3000`.

## Running Tests

The test suite uses Jest and focuses heavily on integration and security testing.
To run tests:
```bash
npm run test
```

*Note: Tests run with `--experimental-vm-modules` to support ES module mocking using `jest.unstable_mockModule`.*

## Example API Requests

### 1. Extract a Transaction
**POST** `/api/transactions/extract`
```json
{
  "text": "Uber Ride\n12/11/2025 → ₹1,250.00 debited\nAvailable Balance → ₹17,170.50"
}
```

### 2. List Transactions (Paginated)
**GET** `/api/transactions?limit=10`

### 3. Fetch Single Transaction
**GET** `/api/transactions/:id`

### 4. Delete Transaction
**DELETE** `/api/transactions/:id`

## Assumptions and Tradeoffs

- **Cursor Pagination:** Uses CUID `id` for cursor pagination. This assumes CUIDs are roughly time-sortable and unique. For strict chronological sorting across massive datasets, a ULID or a dedicated sequence column might be preferred.
- **Regex Parsing:** Currently relies on Regex rather than LLMs for extraction to optimize for speed and cost. This assumes transaction formats are somewhat predictable. If formats vary wildly, an LLM-based fallback could be introduced.
- **Database Hooks:** The auto-provisioning of organizations is tied to Better Auth's database hooks. This tightly couples business logic (org creation) to the authentication library.
