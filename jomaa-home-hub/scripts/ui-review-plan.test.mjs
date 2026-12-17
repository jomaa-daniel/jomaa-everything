import assert from "node:assert/strict";
import { test } from "node:test";
import { evidencePairs } from "./ui-review-plan.mjs";

const repo = { id: 1, full_name: "fixture/hub", owner: { login: "fixture" } };
const oid = (value) => value.repeat(40);
const ref = (name, commit, repository = repo) => ({ ref: name, sha: oid(commit), repo: repository });
const main = ref("main", "a");
const harness = ref("mock-harness", "b");
const browsers = ref("browser-coverage", "c");
const review = ref("visual-review", "d");
const harnessPR = { number: 1, base: main, head: harness };
const browserPR = { number: 2, base: harness, head: browsers };
const reviewPR = { number: 3, base: browsers, head: review };
const readCurrent = () => reviewPR;

test("plans separately named exact comparisons from the top PR through the open ancestors", () => {
  const fork = { ...browserPR, head: { ...browsers, repo: { ...repo, id: 2 } } };
  const open = [harnessPR, browserPR, fork];
  assert.deepEqual(
    evidencePairs({ pull_request: reviewPR }, (base) => open.filter((pr) => pr.head.ref === base.ref), readCurrent),
    [
      { id: "pr-3", base: oid("c"), head: oid("d") },
      { id: "pr-2", base: oid("b"), head: oid("c") },
      { id: "pr-1", base: oid("a"), head: oid("b") },
    ],
  );
});

test("uses the current base when a push event arrives with an older base SHA", () => {
  const previous = { ...reviewPR, base: { ...browsers, sha: oid("e") } };
  assert.deepEqual(
    evidencePairs({ pull_request: previous }, () => [], readCurrent),
    [{ id: "pr-3", base: oid("c"), head: oid("d") }],
  );
});

test("rejects a run superseded by a newer candidate head", () => {
  const previous = { ...reviewPR, head: { ...review, sha: oid("e") } };
  assert.throws(() => evidencePairs({ pull_request: previous }, assert.fail, readCurrent), /newer head/);
});

test("refuses to substitute a moved stack base or an ambiguous parent", () => {
  const moved = { ...browserPR, head: ref("browser-coverage", "e") };
  assert.throws(() => evidencePairs({ pull_request: reviewPR }, () => [moved], readCurrent), /moved from/);
  const duplicated = { ...browserPR, number: 5 };
  assert.throws(
    () => evidencePairs({ pull_request: reviewPR }, () => [browserPR, duplicated], readCurrent),
    /Multiple open pull requests/,
  );
});

test("plans a standalone merge queue comparison without querying open PRs", () => {
  assert.deepEqual(
    evidencePairs({ merge_group: { base_sha: oid("a"), head_sha: oid("d") } }, assert.fail, assert.fail),
    [{ id: "merge-group", base: oid("a"), head: oid("d") }],
  );
});
