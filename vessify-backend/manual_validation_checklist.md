# Vessify — Real Database Validation Checklist

This checklist is designed to manually verify the complete end-to-end flow of the Vessify backend against a live PostgreSQL database. Ensure the server is running (`npm run dev`) and connected to your database before beginning.

---

### Prerequisites
Before running these tests, keep a database client (like pgAdmin, DBeaver, or `psql`) open to inspect the database state manually. Use `npx prisma studio` for an easy GUI.

---

## 1. User Registration Succeeds

**Exact API Call:**
```bash
curl -X POST http://localhost:3000/api/auth/sign-up/email \
  -H "Content-Type: application/json" \
  -d '{
    "email": "test@vessify.io",
    "password": "Password123!",
    "name": "Test User"
  }' -v
```

**Expected Response:**
- **Status:** `200 OK`
- **Headers:** Contains `Set-Cookie: better-auth.session_token=...`
- **Body:** `{ "user": { "id": "...", "email": "test@vessify.io", ... }, "session": { ... } }`

---

## 2. User Login Succeeds

*Note: Registration automatically logs you in. To test login explicitly, delete your cookies and run:*

**Exact API Call:**
```bash
curl -X POST http://localhost:3000/api/auth/sign-in/email \
  -H "Content-Type: application/json" \
  -d '{
    "email": "test@vessify.io",
    "password": "Password123!"
  }' -c cookies.txt -v
```
*(We use `-c cookies.txt` to save the session token for subsequent protected route requests).*

**Expected Response:**
- **Status:** `200 OK`
- **Headers:** Contains `Set-Cookie: better-auth.session_token=...`
- **Body:** `{ "user": { ... }, "session": { ... } }`

---

## 3. Session Row is Created

**Expected Database State:**
```sql
SELECT * FROM "Session" WHERE "userId" = (SELECT id FROM "User" WHERE email = 'test@vessify.io');
```
**Expected Outcome:**
At least one row exists. The `token` column should match the session token received in the `Set-Cookie` header.

---

## 4. Organization Row is Created

*(Vessify hooks automatically create an org on user registration)*

**Expected Database State:**
```sql
SELECT * FROM "Organization" WHERE name = 'Test User''s Organization';
```
**Expected Outcome:**
Exactly one row exists. Take note of the `id` column for the next steps.

---

## 5. Member Row is Created

**Expected Database State:**
```sql
SELECT * FROM "Member" 
WHERE "userId" = (SELECT id FROM "User" WHERE email = 'test@vessify.io') 
  AND "organizationId" = (SELECT id FROM "Organization" WHERE name = 'Test User''s Organization');
```
**Expected Outcome:**
Exactly one row exists with role `owner`.

---

## 6. activeOrganizationId is Persisted

*(Vessify hooks automatically stamp the session with the new org ID)*

**Expected Database State:**
```sql
SELECT "activeOrganizationId" FROM "Session" WHERE "userId" = (SELECT id FROM "User" WHERE email = 'test@vessify.io');
```
**Expected Outcome:**
The `activeOrganizationId` column MUST NOT be null. It must perfectly match the `id` of the Organization created in Step 4.

---

## 7. Protected Routes Work

**Exact API Call:**
```bash
curl -X GET http://localhost:3000/api/transactions \
  -b cookies.txt -v
```

**Expected Response:**
- **Status:** `200 OK`
- **Body:** `{ "transactions": [], "hasMore": false, "nextCursor": null }`

*(If you receive a `401 Unauthorized` or `403 Forbidden`, the session or activeOrganizationId is missing or invalid).*

---

## 8. Transaction Creation Works

**Exact API Call:**
```bash
curl -X POST http://localhost:3000/api/transactions/extract \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{
    "text": "Paid Rs. 1,500.00 to Starbucks\nDate: 21 Jun 2026\nAvailable Bal: Rs. 10,000.00"
  }'
```

**Expected Response:**
- **Status:** `201 Created`
- **Body:**
  ```json
  {
    "transaction": {
      "id": "<transaction_id>",
      "amount": -1500,
      "description": "Starbucks",
      "balance": 10000,
      "date": "2026-06-21T00:00:00.000Z",
      "confidence": 0.85
    },
    "confidence": 0.85
  }
  ```

**Expected Database State:**
```sql
SELECT amount, "organizationId" FROM "Transaction" WHERE id = '<transaction_id>';
```
**Expected Outcome:** One row exists with `amount = -1500` and the `organizationId` perfectly matches the Organization from Step 4.

---

## 9. Transaction Listing Works

**Exact API Call:**
```bash
curl -X GET "http://localhost:3000/api/transactions?limit=5" \
  -b cookies.txt
```

**Expected Response:**
- **Status:** `200 OK`
- **Body:**
  ```json
  {
    "transactions": [
      {
        "id": "<transaction_id>",
        "amount": -1500,
        "description": "Starbucks"
        ...
      }
    ],
    "hasMore": false,
    "nextCursor": null
  }
  ```

---

## 10. Transaction Deletion Works

**Exact API Call:**
```bash
# Replace <transaction_id> with the ID received in Step 8
curl -X DELETE http://localhost:3000/api/transactions/<transaction_id> \
  -b cookies.txt -v
```

**Expected Response:**
- **Status:** `200 OK`
- **Body:** `{ "message": "Transaction deleted" }`

**Expected Database State:**
```sql
SELECT * FROM "Transaction" WHERE id = '<transaction_id>';
```
**Expected Outcome:**
Zero rows. The transaction has been permanently deleted.
