#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import config from "../config.json" with { type: "json" };
import { credentials, withSecretFile } from "./credentials.mjs";

function publish() {
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const { environment, secrets } = credentials(cwd, config.deploy, process.env);
  const result = withSecretFile(secrets, (file) =>
    spawnSync("npx", ["wrangler", "deploy", "--secrets-file", file], {
      cwd,
      env: environment,
      stdio: "inherit",
    }),
  );
  if (result.status !== 0) throw new Error("wrangler deploy failed");
  console.log("Deployed the health page with its HUB_PASSWORD secret");
}

try {
  publish();
} catch (error) {
  console.error(`deploy: ${error.message}`);
  process.exitCode = 1;
}
