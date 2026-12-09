import { test } from "node:test";
import assert from "node:assert/strict";
import { guestClientKey, guestOptimizeLimit } from "../server/optimize-rate-limit";

function fakeReq(ip: string): any {
  return { headers: { "x-forwarded-for": `${ip}, 10.0.0.1` }, ip: "10.0.0.1" };
}

function call(mw: any, req: any): number {
  let status = 200;
  const res: any = {
    setHeader() {},
    status(code: number) { status = code; return res; },
    json() { return res; },
  };
  mw(req, res, () => {});
  return status;
}

test("keys guests on the first forwarded address", () => {
  assert.equal(guestClientKey(fakeReq("203.0.113.7")), "203.0.113.7");
  assert.equal(guestClientKey({ headers: {}, ip: "198.51.100.2" } as any), "198.51.100.2");
});

test("lets signed-in users through without counting", () => {
  const mw = guestOptimizeLimit(() => true);
  for (let i = 0; i < 50; i++) assert.equal(call(mw, fakeReq("203.0.113.50")), 200);
});

test("allows 10 guest solves per visitor, then answers 429", () => {
  const mw = guestOptimizeLimit(() => false);
  for (let i = 0; i < 10; i++) assert.equal(call(mw, fakeReq("203.0.113.8")), 200);
  assert.equal(call(mw, fakeReq("203.0.113.8")), 429);
  // A different visitor still gets through.
  assert.equal(call(mw, fakeReq("203.0.113.9")), 200);
});
