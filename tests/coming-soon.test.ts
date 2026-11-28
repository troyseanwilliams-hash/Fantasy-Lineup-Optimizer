import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldShowComingSoon, normalizeEmail, isOpenPath } from "../shared/coming-soon";
import { registerComingSoon, RATE } from "../server/coming-soon";

const g = (o: any = {}) => shouldShowComingSoon({ enabled: true, path: "/", user: null, ...o });

test("gate rules", () => {
  assert.equal(g(), true);
  assert.equal(g({ enabled: false }), false);
  assert.equal(g({ user: { isAdmin: true } }), false);
  assert.equal(g({ user: { isAdmin: false }, tier: "star" }), false);
  assert.equal(g({ user: { isAdmin: false }, tier: "pro" }), false);
  assert.equal(g({ user: { isAdmin: false }, tier: "free" }), true);
  assert.equal(g({ user: { isAdmin: false }, tier: undefined }), true);
  assert.equal(g({ user: null, tier: "pro" }), true);
  assert.equal(g({ path: "/optimizer/3" }), true);
  assert.equal(g({ path: "/login" }), false);
  assert.equal(g({ path: "/terms" }), false);
  assert.equal(isOpenPath("/loginx"), false);
});
test("email validation", () => {
  assert.equal(normalizeEmail("  Fan@Example.COM "), "fan@example.com");
  for (const bad of ["", "a@b", "a b@c.com", "@x.com", "a@.com", 5, null, "a@b..com"]) assert.equal(normalizeEmail(bad as any), null);
});
function setup() {
  let h: Function = () => {};
  const saved: string[] = [];
  let t = 0;
  registerComingSoon({ post: (_p: string, fn: Function) => { h = fn; } } as any, {
    exists: async (e) => saved.includes(e), save: async (e) => { saved.push(e); }, now: () => t,
  });
  const call = async (email: any, ip = "1.1.1.1") => {
    let status = 200, body: any;
    const res: any = { status: (s: number) => { status = s; return res; }, json: (b: any) => { body = b; return res; } };
    await h({ body: { email }, headers: { "x-forwarded-for": ip }, ip }, res);
    return { status, body };
  };
  return { call, saved, advance: (ms: number) => { t += ms; } };
}
test("subscribe saves, dedups, rejects bad email", async () => {
  const s = setup();
  assert.equal((await s.call("A@b.com")).status, 200);
  assert.equal((await s.call("a@b.com")).status, 200);
  assert.deepEqual(s.saved, ["a@b.com"]);
  assert.equal((await s.call("nope")).status, 400);
});
test("rate limit per ip, resets after window", async () => {
  const s = setup();
  for (let i = 0; i < RATE.max; i++) assert.equal((await s.call(`u${i}@x.com`)).status, 200);
  assert.equal((await s.call("late@x.com")).status, 429);
  assert.equal((await s.call("other@x.com", "2.2.2.2")).status, 200);
  s.advance(RATE.windowMs + 1);
  assert.equal((await s.call("late@x.com")).status, 200);
});
