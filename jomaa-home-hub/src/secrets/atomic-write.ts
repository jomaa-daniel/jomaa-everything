import { open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

/** Replace a resolved file without changing its permissions or disturbing the release symlink. */
export async function replaceFile(target: string, text: string, check: () => void) {
  const metadata = await stat(target);
  const permissions = metadata.mode & 0o7777;
  const suffix = randomBytes(12).toString("hex");
  const path = join(dirname(target), `.${basename(target)}.${suffix}.tmp`);
  const draft = await open(path, "wx", 0o600);
  let committed = false;
  try {
    try {
      check();
      await draft.writeFile(text, { encoding: "utf8" });
      await draft.chmod(permissions);
      await draft.sync();
    } finally {
      await draft.close();
    }
    check();
    await rename(path, target);
    committed = true;
  } finally {
    if (!committed) await rm(path, { force: true });
  }
}
