import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { TLSSocket } from "node:tls";
import { test } from "node:test";
import { clientIP, isHTTPS, LoginLimiter, visitorScheme } from "./limiter.js";

test("a client is blocked after five failures", () => {
  const l = new LoginLimiter();
  let now = 1_000_000_000;
  l.now = () => now;
  for (let i = 0; i < 5; i++) {
    assert.ok(l.allow("1.2.3.4").ok, `blocked after ${i} failures`);
    l.fail("1.2.3.4");
  }
  assert.deepEqual(l.allow("1.2.3.4"), { ok: false, waitMs: 15 * 60 * 1000 });
  assert.ok(l.allow("5.6.7.8").ok, "another client was blocked");
  now += 15 * 60 * 1000 + 1000;
  assert.ok(l.allow("1.2.3.4").ok, "still blocked after the window passed");
});

test("once the global budget is used, clients that failed wait and new clients get one try", () => {
  const l = new LoginLimiter();
  for (let i = 0; i < 50; i++) {
    l.fail(`client-${i}`);
  }
  assert.equal(l.allow("client-3").ok, false, "global budget not enforced");
  assert.ok(l.allow("fresh-client").ok, "a client without failures was locked out");
  l.fail("fresh-client");
  assert.equal(l.allow("fresh-client").ok, false, "a new client got more than one try");
});

test("an attempt counts before its password is checked", () => {
  const l = new LoginLimiter();
  const pending = Array.from({ length: 7 }, () => l.begin("burst"));
  assert.equal(pending.filter((attempt) => attempt.ok).length, 5, "concurrent attempts all passed");
  const passed = l.begin("other");
  assert.ok(passed.ok);
  passed.finish(true);
  for (let i = 0; i < 5; i++) {
    const attempt = l.begin("other");
    assert.ok(attempt.ok, `a correct password used up attempt ${i}`);
    attempt.finish(false);
  }
  assert.equal(l.begin("other").ok, false);
});

test("success clears a client's failures", () => {
  const l = new LoginLimiter();
  for (let i = 0; i < 4; i++) l.fail("me");
  l.succeed("me");
  for (let i = 0; i < 4; i++) l.fail("me");
  assert.ok(l.allow("me").ok, "failures before a successful sign-in still counted");
});

function request(remoteAddress: string, headers: Record<string, string>, tls = false): IncomingMessage {
  const proto: object = tls ? TLSSocket.prototype : Socket.prototype;
  const socket: unknown = Object.create(proto, { remoteAddress: { value: remoteAddress } });
  return { socket, headers } as unknown as IncomingMessage;
}

test("forwarded headers are only trusted from the local proxy", () => {
  const forwarded = { "cf-connecting-ip": "203.0.113.9", "cf-visitor": '{"scheme":"https"}' };
  const local = request("127.0.0.1", forwarded);
  assert.equal(clientIP(local), "203.0.113.9");
  assert.ok(isHTTPS(local), "tunnel request not seen as HTTPS");
  assert.equal(clientIP(request("::ffff:127.0.0.1", forwarded)), "203.0.113.9");

  const remote = request("192.168.1.50", forwarded);
  assert.equal(clientIP(remote), "192.168.1.50", "forged header trusted");
  assert.equal(isHTTPS(remote), false, "forged CF-Visitor trusted");

  assert.ok(isHTTPS(request("192.168.1.50", {}, true)), "direct TLS not seen as HTTPS");
  assert.equal(clientIP(request("127.0.0.1", { "cf-connecting-ip": "not an ip" })), "127.0.0.1");
  const visitor = (header: string) => visitorScheme(request("127.0.0.1", { "cf-visitor": header }));
  assert.equal(visitor('{"scheme":"http"}'), "http");
  assert.equal(visitor("not json"), null);
  assert.equal(visitor('{"scheme":"ftp"}'), null);
  assert.equal(
    isHTTPS(request("127.0.0.1", { "cf-visitor": '{"scheme":"http"}', "x-forwarded-proto": "https" })),
    false,
    "the tunnel's own HTTPS leg counted as the visitor's",
  );
});

test("a settled login cannot remove a second failure recorded at the same instant", () => {
  const limiter = new LoginLimiter();
  limiter.now = () => 1000;
  const attempt = limiter.begin("browser");
  assert.ok(attempt.ok);
  for (let n = 0; n < limiter.global; n++) limiter.fail("client-" + String(n));
  attempt.finish(true);
  attempt.finish(true);
  assert.equal(limiter.allow("client-1").ok, false);
  assert.equal(limiter.allow("browser").ok, true);
});
