# UI review agent configuration

- **copilotPackage** pins the GitHub Copilot CLI installed on the Actions runner.
- **model** selects the vision model used to inspect the evidence.
- **turnTimeoutSeconds** limits the duration of an individual model request.
- **maxTurns** limits the number of requests in a review.
- **maxInspectionsPerTurn** limits the number of screenshot inspections the agent can request at once.
- **minComparisons** sets the minimum number of before-and-after pairs the agent must inspect.
- **minChallenges** sets the minimum number of narrow or zoomed candidate screenshots the agent must inspect.
