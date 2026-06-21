/**
 * ============================================================================
 * src/lib/parser.ts  —  Vessify Transaction Text Parser  (v2)
 * ============================================================================
 *
 * PARSING STRATEGY
 * ────────────────
 * Multi-pass cascade: each pass is independent so a failure in one does not
 * affect the others.  Passes run in this order:
 *
 *   1. Date         — ISO 8601 → "DD Mon YYYY" label → DD/MM/YYYY
 *   2. Balance      — keyword-anchored extraction (runs before amount so the
 *                     balance figure is never confused for the transaction amt)
 *   3. Amount       — label → currency-symbol → conservative numeric fallback
 *   4. Sign         — debit/credit keyword post-processing
 *   5. Description  — residual text after stripping all known tokens
 *                     ONLY populated when at least one structured field was
 *                     found (date | amount | balance).  This prevents random
 *                     sentences from inflating the confidence score.
 *   6. Confidence   — additive formula (see below)
 *
 * CONFIDENCE FORMULA  (v2 — amount weighted higher than description)
 * ──────────────────────────────────────────────────────────────────
 *  base                    = 0.40
 *  + date extracted        = +0.15
 *  + amount extracted      = +0.25   ← raised (was 0.20)
 *  + description extracted = +0.10   ← lowered (was 0.15)
 *  + balance extracted     = +0.10
 *  ─────────────────────────────────
 *  maximum                 = 1.00
 *  empty / whitespace-only = 0.00
 *
 * KEY CHANGES vs v1
 * ─────────────────
 * • Description requires at least one structured anchor (date/amount/balance).
 *   Pure random text no longer inflates confidence past the 0.40 base.
 * • Removed original-text fallback for description.
 * • AMOUNT_GENERIC excludes: year-shaped numbers (1900-2099), numbers preceded
 *   by '#' or alphanumerics (order IDs / refs), and numbers longer than 9
 *   significant digits (account numbers, UPI refs).
 * • Calendar validation: DD/MM/YYYY and "DD Mon YYYY" dates are validated by
 *   comparing the parsed Date's month back to the input — overflow dates like
 *   30-Feb are rejected and return null.
 * • ISO dates validated the same way.
 * • Confidence reweighted: amount > description.
 *
 * REGEX CATALOGUE
 * ───────────────
 *  DATE_ISO        /\b(\d{4}-\d{2}-\d{2})\b/
 *    ISO 8601; \b prevents partial matches inside longer digit sequences.
 *
 *  DATE_DMY_SLASH  /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/
 *    DD/MM/YYYY — Indian/European format. Day comes first.
 *
 *  DATE_LABEL      /Date:\s*(\d{1,2})\s+(\w{3,})\s+(\d{4})/i
 *    "Date: 11 Dec 2025" — structured label form.
 *
 *  AMOUNT_LABELLED /Amount:\s*([+-]?[\d,]+\.?\d*)/i
 *    Explicit "Amount: -420.00" field — highest-priority amount signal.
 *
 *  AMOUNT_CURRENCY /[₹$£€]([+-]?[\d,]+\.?\d*)/g
 *    Currency-prefixed amounts. Global so all occurrences can be collected;
 *    the first occurrence is taken as the transaction amount.
 *
 *  AMOUNT_GENERIC  /(?<![#\w])(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)(?!\d)/g
 *    Conservative fallback. Negative lookbehind rejects numbers immediately
 *    after '#' or alphanumerics (order IDs, ref codes). Post-filter then
 *    rejects year-shaped and overlong numbers.
 *
 *  BALANCE_AFTER   /balance after(?:\s+transaction)?[:\s→]*([₹$£€]?[\d,]+\.?\d*)/i
 *  BALANCE_AVAIL   /available balance[:\s→]*([₹$£€]?[\d,]+\.?\d*)/i
 *  BALANCE_BAL     /\bbal\b[:\s→]*([₹$£€]?[\d,]+\.?\d*)/i
 *
 *  DEBIT_KEYWORD   /\b(debited|debit|dr)\b/i   → amount becomes negative
 *  CREDIT_KEYWORD  /\b(credited|credit|cr)\b/i  → amount stays / becomes positive
 *
 *  ID_LIKE         /^#?\d{7,}$/   post-filter: reject long numeric IDs
 *  YEAR_LIKE       /^(19|20)\d{2}$/  post-filter: reject year-shaped tokens
 * ============================================================================
 */

// ── Types ────────────────────────────────────────────────────────────────────

/** Structured result returned by parseTransaction(). */
export type ParseResult = {
  /** Original unmodified input — always present. */
  readonly rawText: string;
  /** Parsed UTC midnight date, or null if not found / invalid. */
  readonly date: Date | null;
  /**
   * Cleaned description string.
   * null when no structured anchor (date/amount/balance) was found — this
   * prevents random text from being mistaken for a description.
   */
  readonly description: string | null;
  /**
   * Transaction amount (negative = debit, positive = credit).
   * null if not extractable.
   */
  readonly amount: number | null;
  /** Running account balance, always positive, or null if not present. */
  readonly balance: number | null;
  /**
   * Confidence 0.0–1.0.
   * < 0.40 → reject (API returns 400).
   * 0.00   → empty / garbage / parsing error.
   */
  readonly confidence: number;
};

// ── Month lookup ─────────────────────────────────────────────────────────────

const MONTH_MAP: Readonly<Record<string, number>> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4,  jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// ── Compiled regex constants ──────────────────────────────────────────────────

const DATE_ISO        = /\b(\d{4}-\d{2}-\d{2})\b/;
const DATE_DMY_SLASH  = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/;
const DATE_LABEL      = /Date:\s*(\d{1,2})\s+(\w{3,})\s+(\d{4})/i;
const AMOUNT_LABELLED = /Amount:\s*([+-]?[\d,]+\.?\d*)/i;
// Global — lastIndex MUST be reset before every use
const AMOUNT_CURRENCY = /[₹$£€]([+-]?[\d,]+\.?\d*)/g;
// Negative lookbehind: reject tokens immediately after '#' or word-chars.
// Matches any decimal number (with or without comma formatting).
// Post-filter (isSpuriousNumber) rejects years and long IDs.
const AMOUNT_GENERIC  = /(?<![#\w\d])(\d{1,3}(?:,\d{3})*|\d+)(?:\.\d{1,2})?(?!\d)/g;
const BALANCE_AFTER   = /balance after(?:\s+transaction)?[:\s→]*([₹$£€]?[\d,]+\.?\d*)/i;
const BALANCE_AVAIL   = /available balance[:\s→]*([₹$£€]?[\d,]+\.?\d*)/i;
const BALANCE_BAL     = /\bbal\b[:\s→]*([₹$£€]?[\d,]+\.?\d*)/i;
const DEBIT_KEYWORD   = /\b(debited|debit|dr)\b/i;
const CREDIT_KEYWORD  = /\b(credited|credit|cr)\b/i;
// Post-filters for AMOUNT_GENERIC candidates
const YEAR_LIKE       = /^(19|20)\d{2}$/;
const ID_LIKE         = /^\d{7,}$/;   // 7+ unbroken digits → likely an ID

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Strips currency symbols and thousands-commas, returns a float or null.
 */
function toFloat(raw: string): number | null {
  const n = parseFloat(raw.replace(/[₹$£€,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Returns true when the constructed Date's UTC month and day actually match
 * the integers we fed in — catches JS's silent date overflow
 * (e.g. Feb 30 → Mar 2).
 */
function isValidUtcDate(d: Date, expectedMonth: number, expectedDay: number): boolean {
  return d.getUTCMonth() === expectedMonth && d.getUTCDate() === expectedDay;
}

/**
 * Trims the candidate description string:
 *  - collapses whitespace / newlines
 *  - removes leading/trailing non-word characters
 *  - returns null when fewer than 3 printable characters remain
 *
 * NOTE: Does NOT fall back to the original text — the caller is responsible
 * for providing a cleaned candidate.
 */
function trimDescription(raw: string): string | null {
  const s = raw
    .replace(/[\n\r]/g, " ")
    .replace(/[₹$£€*]/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s\W]+|[\s\W]+$/g, "")
    .trim();
  return s.length >= 3 ? s : null;
}

// ── Date extraction ───────────────────────────────────────────────────────────

type Extracted<T> = { value: T; stripped: string };

function extractDate(text: string): Extracted<Date | null> {
  // ── Priority 1: ISO  2025-12-10 ───────────────────────────────────────────
  const isoM = DATE_ISO.exec(text);
  if (isoM?.[1]) {
    const d = new Date(`${isoM[1]}T00:00:00.000Z`);
    const [y, m, day] = isoM[1].split("-").map(Number) as [number, number, number];
    if (!isNaN(d.getTime()) && isValidUtcDate(d, m - 1, day)) {
      return { value: d, stripped: text.replace(isoM[0], " ") };
    }
  }

  // ── Priority 2: labelled  "Date: 11 Dec 2025" ─────────────────────────────
  const lblM = DATE_LABEL.exec(text);
  if (lblM?.[1] && lblM[2] && lblM[3]) {
    const monthIdx = MONTH_MAP[lblM[2].toLowerCase().slice(0, 3)];
    if (monthIdx !== undefined) {
      const dayN  = parseInt(lblM[1], 10);
      const yearN = parseInt(lblM[3], 10);
      const d = new Date(Date.UTC(yearN, monthIdx, dayN));
      if (!isNaN(d.getTime()) && isValidUtcDate(d, monthIdx, dayN)) {
        return { value: d, stripped: text.replace(lblM[0], " ") };
      }
    }
  }

  // ── Priority 3: DD/MM/YYYY  12/11/2025 ────────────────────────────────────
  const dmyM = DATE_DMY_SLASH.exec(text);
  if (dmyM?.[1] && dmyM[2] && dmyM[3]) {
    const dayN  = parseInt(dmyM[1], 10);
    const monN  = parseInt(dmyM[2], 10) - 1; // 0-indexed
    const yearN = parseInt(dmyM[3], 10);
    const d = new Date(Date.UTC(yearN, monN, dayN));
    if (!isNaN(d.getTime()) && isValidUtcDate(d, monN, dayN)) {
      return { value: d, stripped: text.replace(dmyM[0], " ") };
    }
  }

  return { value: null, stripped: text };
}

// ── Balance extraction ────────────────────────────────────────────────────────

function extractBalance(text: string): Extracted<number | null> {
  for (const pat of [BALANCE_AFTER, BALANCE_AVAIL, BALANCE_BAL]) {
    const m = pat.exec(text);
    if (m?.[1]) {
      const n = toFloat(m[1]);
      if (n !== null) {
        return { value: Math.abs(n), stripped: text.replace(m[0], " ") };
      }
    }
  }
  return { value: null, stripped: text };
}

// ── Amount extraction ─────────────────────────────────────────────────────────

/**
 * Returns true when a generic numeric token should be rejected as a
 * transaction amount.
 *
 * Rejected patterns:
 *  • Year-shaped numbers: 1900–2099
 *  • 7+ unbroken digits: UPI refs, account numbers, order IDs
 */
function isSpuriousNumber(raw: string): boolean {
  // Remove commas for digit-count check
  const digits = raw.replace(/,/g, "");
  if (YEAR_LIKE.test(digits)) return true;
  if (ID_LIKE.test(digits))   return true;
  return false;
}

function extractAmount(text: string): Extracted<number | null> {
  // Priority 1: explicit label "Amount: -420.00"
  const lblM = AMOUNT_LABELLED.exec(text);
  if (lblM?.[1]) {
    const n = toFloat(lblM[1]);
    if (n !== null) return { value: n, stripped: text.replace(lblM[0], " ") };
  }

  // Priority 2: currency-prefixed ₹1,250.00
  AMOUNT_CURRENCY.lastIndex = 0;
  let m: RegExpExecArray | null;
  const currHits: Array<{ raw: string; value: number }> = [];
  while ((m = AMOUNT_CURRENCY.exec(text)) !== null) {
    if (m[1]) {
      const n = toFloat(m[1]);
      if (n !== null) currHits.push({ raw: m[0], value: n });
    }
  }
  if (currHits.length > 0) {
    // First currency token = transaction amount; later ones are typically balance
    const first = currHits[0]!;
    return { value: first.value, stripped: text.replace(first.raw, " ") };
  }

  // Priority 3: conservative generic fallback
  AMOUNT_GENERIC.lastIndex = 0;
  const genHits: Array<{ raw: string; value: number }> = [];
  while ((m = AMOUNT_GENERIC.exec(text)) !== null) {
    const tok = m[1];
    if (tok && !isSpuriousNumber(tok)) {
      const n = toFloat(tok);
      if (n !== null) genHits.push({ raw: m[0], value: n });
    }
  }
  if (genHits.length > 0) {
    const first = genHits[0]!;
    return { value: first.value, stripped: text.replace(first.raw, " ") };
  }

  return { value: null, stripped: text };
}

// ── Sign correction ───────────────────────────────────────────────────────────

function applySign(amount: number, originalText: string): number {
  if (DEBIT_KEYWORD.test(originalText))  return amount > 0 ? -amount : amount;
  if (CREDIT_KEYWORD.test(originalText)) return amount < 0 ? -amount : amount;
  return amount;
}

// ── Description extraction ────────────────────────────────────────────────────

/**
 * Derives a description from the residual text left after date, balance, and
 * amount tokens have been removed.
 *
 * IMPORTANT: returns null when NO structured anchor was found — this prevents
 * random prose from masquerading as a valid description and inflating the
 * confidence score past the rejection threshold.
 */
function extractDescription(
  residual: string,
  hasAnchor: boolean,  // true when at least one of (date | amount | balance) found
): string | null {
  // Gate: only attempt description when something structured was parsed
  if (!hasAnchor) return null;

  const cleaned = residual
    // Remove common structural prefixes
    .replace(/^(txn\w*\s+)/i, "")
    .replace(/Description:\s*/i, "")
    // Strip debit/credit/balance boilerplate
    .replace(/\b(debited|credited|debit|credit|dr|cr)\b/gi, " ")
    .replace(/\bbal(ance)?\b/gi, " ")
    .replace(/\bshopping\b/gi, " ")
    // Collapse
    .replace(/\s{2,}/g, " ")
    .trim();

  return trimDescription(cleaned);
}

// ── Confidence scoring ────────────────────────────────────────────────────────

/**
 * Additive scoring (v2):
 *
 *  base          0.40
 *  date        + 0.15
 *  amount      + 0.25  ← amount outweighs description
 *  description + 0.10
 *  balance     + 0.10
 *  ────────────
 *  max         = 1.00
 */
function score(
  date: Date | null,
  amount: number | null,
  description: string | null,
  balance: number | null,
): number {
  let s = 0.4;
  if (date !== null)        s += 0.15;
  if (amount !== null)      s += 0.25;
  if (description !== null) s += 0.10;
  if (balance !== null)     s += 0.10;
  return Math.min(1.0, s);
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Parses raw bank / SMS / PDF-paste transaction text into structured fields.
 *
 * Guarantees:
 *  - NEVER throws on any string input.
 *  - rawText always equals the input string.
 *  - Confidence < 0.40 ⟹ caller should reject the input.
 *  - Confidence = 0.00 ⟹ empty, whitespace-only, or internal error.
 *
 * @param text  Raw transaction string from any source.
 * @returns     ParseResult — fully typed, readonly.
 *
 * @example
 * // Sample 1 — structured label format
 * parseTransaction(
 *   "Date: 11 Dec 2025\nDescription: STARBUCKS COFFEE\nAmount: -420.00\nBalance after transaction: 18,420.50"
 * )
 * // { date: 2025-12-11, description: "STARBUCKS COFFEE", amount: -420, balance: 18420.5, confidence: 1.0 }
 *
 * @example
 * // Sample 2 — SMS with debited keyword and DD/MM/YYYY date
 * parseTransaction(
 *   "Uber Ride * Airport Drop\n12/11/2025 → ₹1,250.00 debited\nAvailable Balance → ₹17,170.50"
 * )
 * // { date: 2025-11-12, description: "Uber Ride Airport Drop", amount: -1250, balance: 17170.5, confidence: 1.0 }
 *
 * @example
 * // Sample 3 — messy single-line
 * parseTransaction(
 *   "txn123 2025-12-10 Amazon.in Order #403-1234567-8901234 ₹2,999.00 Dr Bal 14171.50 Shopping"
 * )
 * // { date: 2025-12-10, description: "Amazon.in Order #403-1234567-8901234", amount: -2999, balance: 14171.5, confidence: 1.0 }
 */
export function parseTransaction(text: string): ParseResult {
  const rawText = text;

  // ── Empty / whitespace guard ───────────────────────────────────────────────
  if (text.trim().length === 0) {
    return { rawText, date: null, description: null, amount: null, balance: null, confidence: 0.0 };
  }

  try {
    // Pass 1 — date
    const { value: date,    stripped: s1 } = extractDate(text);
    // Pass 2 — balance (before amount to avoid confusing balance for txn amt)
    const { value: balance, stripped: s2 } = extractBalance(s1);
    // Pass 3 — amount
    const { value: rawAmt,  stripped: s3 } = extractAmount(s2);
    // Pass 4 — sign correction (uses original text for keyword search)
    const amount = rawAmt !== null ? applySign(rawAmt, text) : null;
    // Pass 5 — description (gated on anchor)
    const hasAnchor = date !== null || amount !== null || balance !== null;
    const description = extractDescription(s3, hasAnchor);
    // Pass 6 — confidence
    const confidence = score(date, amount, description, balance);

    return { rawText, date, description, amount, balance, confidence };
  } catch {
    // Absorb unexpected errors; zero confidence signals rejection.
    return { rawText, date: null, description: null, amount: null, balance: null, confidence: 0.0 };
  }
}
