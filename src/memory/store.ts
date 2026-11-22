/**
 * Privacy-aware long-term memory for the agent.
 *
 * Rules, enforced here rather than in the prompt:
 * 1. Only facts the user stated are stored. Text the agent read on a web page never is
 *    (pages are untrusted and can plant "memories").
 * 2. Secrets and identifiers are refused outright: card numbers (Luhn-checked), Aadhaar,
 *    PAN, passwords, OTPs and API keys.
 * 3. Contact details are allowed only if the user said so explicitly (allowContact).
 * 4. forget() deletes for real - the fact is removed from disk, not flagged.
 * 5. Facts expire after a TTL unless pinned.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type MemorySource = "user" | "web" | "agent";

export interface MemoryFact {
  id: string;
  text: string;
  createdAt: number;
  expiresAt: number | null;
}

export interface RememberOptions {
  source: MemorySource;
  allowContact?: boolean;
  pinned?: boolean;
}

export type RememberResult =
  | { ok: true; fact: MemoryFact; duplicate: boolean }
  | { ok: false; reason: string };

const DAY = 24 * 60 * 60 * 1000;

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Returns why the text must not be stored, or null if it is fine. */
export function sensitiveReason(text: string, allowContact = false): string | null {
  for (const m of text.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return "looks like a payment card number";
  }
  // exactly 12 digits, not a slice of a longer number (an order id must not look like Aadhaar)
  if (/(?<!\d[ -]?)\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b(?![ -]?\d)/.test(text)) return "looks like an Aadhaar number";
  if (/\b[A-Z]{5}\d{4}[A-Z]\b/.test(text)) return "looks like a PAN";
  if (/\b(password|passcode|pwd|otp|one[- ]time code|cvv|pin)\b\s*(is|:|=)?\s*\S+/i.test(text))
    return "contains a password, OTP or PIN";
  if (/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bAKIA[0-9A-Z]{16}\b|\bghp_[A-Za-z0-9]{20,}/.test(text))
    return "contains an API key or token";
  if (!allowContact) {
    if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(text)) return "contains an email address (needs explicit consent)";
    if (/(?:\+91[ -]?)?\b[6-9]\d{9}\b/.test(text)) return "contains a phone number (needs explicit consent)";
  }
  return null;
}

const STOP = new Set(["the", "a", "an", "is", "my", "i", "to", "of", "and", "in", "for", "on", "me", "what", "do"]);
const tokens = (s: string) =>
  s.toLowerCase().split(/[^a-z0-9@.+-]+/).filter((t) => t.length > 1 && !STOP.has(t));

export class MemoryStore {
  private facts: MemoryFact[] = [];

  constructor(
    private readonly file: string | null = null,
    private readonly ttlMs = 180 * DAY,
    private readonly now: () => number = Date.now,
  ) {
    if (file && existsSync(file)) this.facts = JSON.parse(readFileSync(file, "utf8"));
    this.purgeExpired();
  }

  remember(text: string, opts: RememberOptions): RememberResult {
    const clean = text.trim().replace(/\s+/g, " ");
    if (!clean) return { ok: false, reason: "empty" };
    if (opts.source !== "user") return { ok: false, reason: `only facts the user stated are stored (source: ${opts.source})` };
    if (clean.length > 500) return { ok: false, reason: "too long - store one short fact at a time" };
    const why = sensitiveReason(clean, opts.allowContact);
    if (why) return { ok: false, reason: why };

    const existing = this.facts.find((f) => f.text.toLowerCase() === clean.toLowerCase());
    if (existing) return { ok: true, fact: existing, duplicate: true };

    const t = this.now();
    const fact: MemoryFact = {
      id: randomUUID().slice(0, 8),
      text: clean,
      createdAt: t,
      expiresAt: opts.pinned ? null : t + this.ttlMs,
    };
    this.facts.push(fact);
    this.save();
    return { ok: true, fact, duplicate: false };
  }

  /** Keyword-overlap recall, best matches first. */
  recall(query: string, k = 5): MemoryFact[] {
    this.purgeExpired();
    const q = new Set(tokens(query));
    if (!q.size) return [];
    return this.facts
      .map((f) => ({ f, score: tokens(f.text).filter((t) => q.has(t)).length }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.f.createdAt - a.f.createdAt)
      .slice(0, k)
      .map((x) => x.f);
  }

  /** Delete by id, or every fact containing the phrase. Returns how many were removed. */
  forget(idOrPhrase: string): number {
    const needle = idOrPhrase.toLowerCase();
    const before = this.facts.length;
    this.facts = this.facts.filter((f) => f.id !== idOrPhrase && !f.text.toLowerCase().includes(needle));
    const removed = before - this.facts.length;
    if (removed) this.save();
    return removed;
  }

  all(): MemoryFact[] {
    this.purgeExpired();
    return [...this.facts];
  }

  private purgeExpired() {
    const t = this.now();
    const before = this.facts.length;
    this.facts = this.facts.filter((f) => f.expiresAt === null || f.expiresAt > t);
    if (this.facts.length !== before) this.save();
  }

  private save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.facts, null, 2));
  }
}
