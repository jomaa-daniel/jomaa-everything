import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const commitOid = /^[0-9a-f]{40}$/;

function pair(id, base, head) {
  assert.match(base, commitOid, `Invalid baseline for ${id}`);
  assert.match(head, commitOid, `Invalid candidate for ${id}`);
  return { id, base, head };
}

/** Plans evidence for each PR and for the candidate as a whole. */
export function evidencePlan(event, openByHead, readPullRequest) {
  if (event.merge_group) {
    const review = pair("merge-group", event.merge_group.base_sha, event.merge_group.head_sha);
    return { pairs: [review], reviewPairId: review.id };
  }
  const requested = event.pull_request;
  assert.ok(requested, "The UI evidence plan requires a pull request or merge group");
  let current = readPullRequest(requested);
  assert.equal(current.head.sha, requested.head.sha, `PR #${requested.number} has a newer head`);
  const pairs = [];
  const seen = new Set();
  while (current) {
    const { number, base, head } = current;
    assert.ok(Number.isSafeInteger(number) && number > 0, "Invalid pull request number");
    assert.ok(!seen.has(number), `Repeated PR #${number} in UI evidence stack`);
    seen.add(number);
    pairs.push(pair(`pr-${number}`, base.sha, head.sha));
    const candidates = openByHead(base).filter(
      (ancestor) => ancestor.head.repo?.id === base.repo.id && ancestor.head.ref === base.ref,
    );
    const ancestor = candidates.find((candidate) => candidate.head.sha === base.sha);
    assert.ok(candidates.length <= 1, `Multiple open pull requests have head ${base.repo.full_name}:${base.ref}`);
    assert.ok(!candidates.length || ancestor, `Stack base ${base.repo.full_name}:${base.ref} moved from ${base.sha}`);
    current = ancestor;
  }
  const candidate = pairs[0];
  if (pairs.length === 1) return { pairs, reviewPairId: candidate.id };
  const review = pair("stack-final", pairs.at(-1).base, candidate.head);
  return { pairs: [...pairs, review], reviewPairId: review.id };
}

function readPullRequest({ base, number }) {
  return JSON.parse(execFileSync("gh", ["api", `repos/${base.repo.full_name}/pulls/${number}`], { encoding: "utf8" }));
}

function openByHead(base) {
  const result = execFileSync(
    "gh",
    [
      "api",
      "--method",
      "GET",
      "--paginate",
      "--slurp",
      `repos/${base.repo.full_name}/pulls`,
      "-f",
      "state=open",
      "-f",
      `head=${base.repo.owner.login}:${base.ref}`,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(result).flat();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.ok(process.env.GITHUB_EVENT_PATH, "GITHUB_EVENT_PATH is required");
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  process.stdout.write(JSON.stringify(evidencePlan(event, openByHead, readPullRequest)) + "\n");
}
