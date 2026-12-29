// Environment files as the deployment reads them: KEY=value entries among
// comments and blank lines. Parsing and serializing keep every line as
// written, so an edit changes only the entries it names.

/** The keys the Secrets page can write. */
export const keyPattern = /^[A-Z][A-Z0-9_]*$/;

/** The key whose length the deployment checks before it starts the hub. */
export const hubPasswordKey = "HUB_PASSWORD";

/** One line: a KEY=value entry, or any other line, kept as written. */
export type EnvLine = { key: string; value: string } | { text: string };

export interface EnvFile {
  lines: EnvLine[];
  trailingNewline: boolean;
}

/** Sets a key, adding it at the end when absent, or deletes every entry of it. */
export type EnvChange = { key: string; value: string } | { key: string; delete: true };

/** A change the rules refuse. Messages name keys, never values. */
export class EnvError extends Error {}

/** The deployment reader uses Python's splitlines() to separate entries. */
const lineBreaks = "\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029";
function hasLineBreak(value: string) {
  for (const separator of lineBreaks) if (value.includes(separator)) return true;
  return false;
}

function lineFromText(row: string): EnvLine {
  const separator = row.indexOf("=");
  if (separator <= 0) return { text: row };
  const key = row.slice(0, separator);
  const value = row.slice(separator + 1);
  return keyPattern.test(key) && !hasLineBreak(value) ? { key, value } : { text: row };
}
export function parseEnv(text: string): EnvFile {
  const rows = text.split("\n");
  const trailingNewline = text.endsWith("\n");
  if (trailingNewline || !text) rows.pop();
  return { lines: rows.map(lineFromText), trailingNewline };
}

export function serializeEnv(file: EnvFile) {
  const rows = file.lines.map((line) => ("text" in line ? line.text : line.key + "=" + line.value));
  if (file.trailingNewline) rows.push("");
  return rows.join("\n");
}

export function envKeys(file: EnvFile) {
  const unique = new Set<string>();
  for (const line of file.lines) if ("key" in line) unique.add(line.key);
  return [...unique];
}
export function envValue({ lines }: EnvFile, key: string): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line && "key" in line && line.key === key) return line.value;
  }
  return null;
}

export function effectiveValue(value: string): string {
  return value.trim().replace(/^['"]+|['"]+$/g, "");
}

/** Validate the whole batch before building a replacement. Duplicate entries retain their original positions. */
export function applyEnvChanges(file: EnvFile, changes: readonly EnvChange[], minimum: number): EnvFile {
  if (!changes.length) throw new EnvError("no changes to save");
  const keys = new Set(envKeys(file));
  const edits = new Map<string, EnvChange>();
  for (const change of changes) {
    const { key } = change;
    if (!keyPattern.test(key)) throw new EnvError("invalid key " + JSON.stringify(key));
    if (edits.has(key)) throw new EnvError(key + " is changed more than once");
    if ("value" in change) {
      if (hasLineBreak(change.value)) throw new EnvError(key + ": values may not contain line breaks");
      if (key === hubPasswordKey && effectiveValue(change.value).length < minimum)
        throw new EnvError(`${hubPasswordKey} must have at least ${minimum} characters`);
    } else {
      if (key === hubPasswordKey) throw new EnvError(key + " can't be deleted");
      if (!keys.has(key)) throw new EnvError(key + " is not in the file");
    }
    edits.set(key, change);
  }
  const lines: EnvLine[] = [];
  for (const line of file.lines) {
    const edit = "key" in line ? edits.get(line.key) : undefined;
    if (!edit) lines.push(line);
    else if ("value" in edit) lines.push({ ...edit });
  }
  let trailingNewline = file.trailingNewline;
  for (const [key, edit] of edits) {
    if (keys.has(key) || !("value" in edit)) continue;
    lines.push({ ...edit });
    trailingNewline = true;
  }
  return { lines, trailingNewline };
}
