import { parseCli } from "./cli.js";
import { stderrLog } from "./log.js";

const shutdown = new AbortController();
const interrupt = () => {
  shutdown.abort();
};
const signals = ["SIGINT", "SIGTERM"] as const;
try {
  const options = parseCli(process.argv.splice(2));
  if (options) {
    for (const signal of signals) process.once(signal, interrupt);
    const runtime = await import("./startup/runtime.js");
    await runtime.run(options, process.env, stderrLog, shutdown.signal);
  }
} catch (error) {
  stderrLog.error("hub stopped", { error });
  process.exitCode = 1;
} finally {
  for (const signal of signals) process.off(signal, interrupt);
}
process.exit(process.exitCode ?? 0);
