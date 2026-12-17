# UI review agent configuration

- **engine** pins the Linux llama.cpp archive by URL and SHA-256 and identifies the executable in the archive.
- **model** pins the quantized vision-language model by URL and SHA-256.
- **projector** pins the compatible vision projector by URL and SHA-256.
- **downloadTimeoutSeconds** limits a model or engine download's network socket idle time.
- **startupTimeoutSeconds** limits the wait for the local inference service to become ready.
- **turnTimeoutSeconds** limits the duration of an individual model request.
- **contextTokens** limits the model's context per request.
- **imageTokens** limits the model's image tokens per screenshot.
- **responseTokens** limits the generated tokens per turn.
- **maxTurns** limits the number of requests in a review.
- **maxInspectionsPerTurn** limits the number of screenshot inspections the agent can request at once.
- **minComparisons** sets the minimum number of before-and-after pairs the agent must inspect.
- **minChallenges** sets the minimum number of narrow or zoomed candidate screenshots the agent must inspect.
