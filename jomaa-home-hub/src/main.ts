import { parseCli } from "./cli.js";
import { stderrLog } from "./log.js";

async function main() {
  const options = parseCli(process.argv.splice(2));
  if (!options) return;
  const stop = new AbortController();
  const shutdown = () => {
    stop.abort();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  try {
    const { run } = await import("./startup/runtime.js");
    await run(options, process.env, stderrLog, stop.signal);
  } finally {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    stderrLog.error("hub stopped", { error });
    process.exit(1);
  },
);
