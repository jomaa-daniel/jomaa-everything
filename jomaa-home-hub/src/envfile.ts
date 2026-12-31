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
const hasLineBreak = (value: string) => Array.from(lineBreaks).some((separator) => value.includes(separator));

export function parseEnv(text: string): EnvFile {
  const trailingNewline = text.endsWith("\n");
  const rows = text ? text.split("\n") : [];
  if (trailingNewline) rows.pop();
  const lines = rows.map((text): EnvLine => {
    const split = text.indexOf("=");
    if (split < 1) return { text };
    const key = text.slice(0, split),
      value = text.slice(split + 1);
    return keyPattern.test(key) && !hasLineBreak(value) ? { key, value } : { text };
  });
  return { lines, trailingNewline };
}
export function serializeEnv({ lines, trailingNewline }: EnvFile) {
  const rows = lines.map((line) => ("key" in line ? `${line.key}=${line.value}` : line.text));
  return rows.join("\n") + (trailingNewline && rows.length ? "\n" : "");
}

/** Later assignments replace values without changing the first occurrence's position. */
export function envValues(file: EnvFile) {
  const values = new Map<string, string>();
  for (const line of file.lines) if ("key" in line) values.set(line.key, line.value);
  return values;
}
export const envKeys = (file: EnvFile) => [...envValues(file).keys()];
export const envValue = (file: EnvFile, key: string) => envValues(file).get(key) ?? null;

export function effectiveValue(value: string): string {
  return value.trim().replace(/^['"]+|['"]+$/g, "");
}

export function applyEnvChanges(file: EnvFile, changes: readonly EnvChange[], minimum: number): EnvFile {
  if (!changes.length) throw new EnvError("no changes to save");
  const current = envValues(file);
  const edits = new Map<string, EnvChange>();
  const added: EnvLine[] = [];
  for (const change of changes) {
    const { key } = change;
    if (!keyPattern.test(key)) throw new EnvError("invalid key " + JSON.stringify(key));
    if (edits.has(key)) throw new EnvError(key + " is changed more than once");
    if ("delete" in change) {
      if (key === hubPasswordKey) throw new EnvError(key + " can't be deleted");
      if (!current.has(key)) throw new EnvError(key + " is not in the file");
    } else {
      if (hasLineBreak(change.value)) throw new EnvError(key + ": values may not contain line breaks");
      if (key === hubPasswordKey && effectiveValue(change.value).length < minimum)
        throw new EnvError(`${hubPasswordKey} must have at least ${minimum} characters`);
      if (!current.has(key)) added.push({ ...change });
    }
    edits.set(key, change);
  }
  const lines = file.lines.flatMap((line): EnvLine[] => {
    const edit = "key" in line && edits.get(line.key);
    if (!edit) return [line];
    return "delete" in edit ? [] : [{ ...edit }];
  });
  return { lines: lines.concat(added), trailingNewline: file.trailingNewline || added.length > 0 };
}
