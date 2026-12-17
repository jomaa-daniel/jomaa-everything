# Hub UI review

The **Hub UI review** workflow runs on pull requests and merge queue candidates. It builds the exact base and
candidate revisions and runs one set of browser scenarios against both sets of UI assets, using dedicated
mock modules with fixture data. The **UI evidence** check links an Actions artifact with paired screenshots,
the compared commit IDs, and TAP results from the candidate's browser suite. The desktop and mobile pairs
cover all hub pages and the representative Lights and Secrets dialogs, including zoomed mobile dialogs.

When a pull request is based on another open pull request, the evidence plan follows same-repository
head refs and verifies each matching commit ID. Each pair of commits has a separate **UI evidence**
check and an artifact named `hub-ui-pr-<number>-before-after-and-tests`. Each capture uses the active
pull request's visual scenarios. Each browser suite runs from its own candidate revision.

The **Adversarial UI review** check opens the same scenarios at narrow widths and increased page zoom. It
asserts that the page fits, its main control is reachable by pointer and keyboard, and representative
dialogs keep keyboard focus and restore it to the opener on Escape. Its check summary links the challenged
screenshots and TAP results. Review the captured states for text clipping, meaningful focus indicators,
readable contrast, and coherent spacing.

The **Agentic UI review** check gives a vision model the current PR's matched screenshots and its challenged
candidate states. The agent chooses which screenshots to inspect, follows up on suspicious states, and cites
observed details when it reports clipping, contrast, visual hierarchy, or other usability issues. Each blocking
finding names its evidence and proposes a fix. The check links the verdict, findings, and inspection trace.
The agent receives fixture screenshots and has no shell or workspace editing tools.

The check runs the pinned Qwen vision model through llama.cpp on the Linux runner. It uses no AI provider
credentials. Candidate images stay on the runner and are sent to the local inference process over loopback.
Any unavailable model or invalid response fails the agentic check. [Review settings](../scripts/ui-review-agent.md)

**UI review required** succeeds when planning, every evidence pair, the adversarial checks, and the agent's
approval succeed.
Only the top pull request of the bootstrap stack contains the workflow. Activate the `main` merge gate
after that pull request lands. A repository administrator can configure it in GitHub. Repository Write
access alone cannot change the ruleset.

1. Open **Settings** → **Rules** → **Rulesets** → **New ruleset** → **New branch ruleset**.
2. Set **Enforcement status** to **Active** and add `main` as the target branch.
3. Enable **Require a pull request before merging** and **Require status checks to pass**.
4. Under **Add checks**, select **UI review required** from GitHub Actions.
5. Leave the bypass list empty to enforce the pull request and UI review requirements for every push to
   `main`. Save the ruleset.

Set **Required approvals** in the pull request rule to require human sign-off on the captured evidence.

## Run locally

From the hub directory, build with `npm run build`. Run `node --test dist/browser/ui-visual.js` with
`JOMAA_VISUAL_OUTPUT` set to an evidence directory and `JOMAA_VISUAL_MODE` set to either `capture` for the
paired evidence scenarios or `challenge` for the adversarial cases. Set `JOMAA_VISUAL_WEB_ENTRY` to the
baseline's built `web.js` to capture the baseline with the candidate's fixtures and browser.
