export type Attrs = Record<string, unknown>;
export interface Log {
  info(message: string, attrs: Attrs): void;
  warn(message: string, attrs: Attrs): void;
  error(message: string, attrs: Attrs): void;
  with(attrs: Attrs): Log;
}

enum Level {
  Info = "INFO",
  Warn = "WARN",
  Error = "ERROR",
}

function display(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  return JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? String(item) : item));
}

function quoted(value: unknown) {
  const text = display(value);
  return /^[^\s"=]+$/.test(text) ? text : JSON.stringify(text);
}

export function newLog(base: Attrs, write: (line: string) => void): Log {
  function log(level: Level) {
    return (message: string, attrs: Attrs) => {
      const fields = [`time=${new Date().toISOString()}`, `level=${level}`, "msg=" + quoted(message)];
      for (const [name, value] of Object.entries({ ...base, ...attrs })) fields.push(name + "=" + quoted(value));
      write(fields.join(" "));
    };
  }
  return {
    info: log(Level.Info),
    warn: log(Level.Warn),
    error: log(Level.Error),
    with: (attrs) => newLog({ ...base, ...attrs }, write),
  };
}
export const stderrLog = newLog({}, (line) => {
  process.stderr.write(line + "\n");
});
export const silentLog = newLog({}, () => undefined);
