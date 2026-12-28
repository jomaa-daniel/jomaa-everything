import assert from "node:assert/strict";
import { test } from "node:test";
import { ScopeId } from "../accounts.js";
import { PageAccess } from "../browser-assets/catalog.js";
import { Delegation, SessionPrincipal } from "./principal.js";

test("a delegation satisfies its page grant without gaining a session or owner access", () => {
  const board = PageAccess.any(ScopeId.Pico, ScopeId.Devices);
  const reader = new Delegation(ScopeId.Pico);
  assert.equal(reader.session, null);
  assert.ok(board.permits(reader));
  assert.ok(!PageAccess.owner.permits(reader));
  assert.ok(!PageAccess.any(ScopeId.Devices).permits(reader));
  const owner = SessionPrincipal.owner();
  assert.ok(PageAccess.owner.permits(owner));
  assert.ok(board.permits(owner));
});
