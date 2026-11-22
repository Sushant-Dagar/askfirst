import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, sensitiveReason } from "../src/memory/store.js";

describe("sensitiveReason", () => {
  it.each([
    ["my card is 4111 1111 1111 1111", /card/],
    ["aadhaar 2345 6789 0123", /Aadhaar/],
    ["PAN ABCDE1234F", /PAN/],
    ["my password is hunter2", /password/],
    ["the OTP: 482913", /password|OTP/],
    ["key sk-abcdefghijklmnopqrstuv", /API key/],
    ["mail me at a@b.co", /email/],
    ["call 9876543210", /phone/],
  ])("refuses %s", (text, why) => {
    expect(sensitiveReason(text)).toMatch(why);
  });

  it("allows ordinary facts and numbers that fail the Luhn check", () => {
    expect(sensitiveReason("prefers replies in Hindi")).toBeNull();
    expect(sensitiveReason("order id 1234 5678 9012 3456")).toBeNull(); // not a valid card
  });

  it("allows contact details only with consent", () => {
    expect(sensitiveReason("email is a@b.co", true)).toBeNull();
  });
});

describe("MemoryStore", () => {
  it("only stores what the user stated", () => {
    const m = new MemoryStore();
    expect(m.remember("lives in Pune", { source: "web" })).toMatchObject({ ok: false });
    expect(m.remember("lives in Pune", { source: "agent" })).toMatchObject({ ok: false });
    expect(m.remember("lives in Pune", { source: "user" })).toMatchObject({ ok: true });
  });

  it("de-duplicates and recalls by keyword", () => {
    const m = new MemoryStore();
    m.remember("Prefers window seats", { source: "user" });
    expect(m.remember("prefers  window seats", { source: "user" })).toMatchObject({ ok: true, duplicate: true });
    m.remember("Vegetarian", { source: "user" });
    expect(m.recall("book a window seat").map((f) => f.text)).toEqual(["Prefers window seats"]);
    expect(m.recall("the")).toEqual([]);
  });

  it("forget deletes from disk, not just from view", () => {
    const file = join(mkdtempSync(join(tmpdir(), "mem-")), "m.json");
    const m = new MemoryStore(file);
    m.remember("Works at Acme", { source: "user" });
    expect(m.forget("acme")).toBe(1);
    expect(readFileSync(file, "utf8")).not.toContain("Acme");
    expect(new MemoryStore(file).all()).toEqual([]);
  });

  it("expires facts after the TTL unless pinned", () => {
    let now = 0;
    const m = new MemoryStore(null, 1000, () => now);
    m.remember("temporary", { source: "user" });
    m.remember("pinned", { source: "user", pinned: true });
    now = 2000;
    expect(m.all().map((f) => f.text)).toEqual(["pinned"]);
  });
});
