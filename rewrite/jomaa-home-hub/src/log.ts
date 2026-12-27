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

function quoted(value: unknown) {
  const text =
    value instanceof Error
      ? value.message
      : typeof value === "string"
        ? value
        : JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? String(v) : v));
  return /^[^\s"=]+$/.test(text) ? text : JSON.stringify(text);
}

class Journal implements Log {
  constructor(
    private readonly base: Attrs,
    private readonly write: (line: string) => void,
  ) {}
  with(attrs: Attrs): Log {
    return new Journal({ ...this.base, ...attrs }, this.write);
  }
  info(msg: string, attrs: Attrs) {
    this.emit(Level.Info, msg, attrs);
  }
  warn(msg: string, attrs: Attrs) {
    this.emit(Level.Warn, msg, attrs);
  }
  error(msg: string, attrs: Attrs) {
    this.emit(Level.Error, msg, attrs);
  }
  private emit(level: Level, message: string, attrs: Attrs) {
    const fields = Object.entries({ ...this.base, ...attrs }).map(([key, value]) => key + "=" + quoted(value));
    this.write([`time=${new Date().toISOString()}`, `level=${level}`, `msg=${quoted(message)}`, ...fields].join(" "));
  }
}
export function newLog(base: Attrs, write: (line: string) => void): Log {
  return new Journal(base, write);
}
export const stderrLog = newLog({}, (line) => {
  process.stderr.write(line + "\n");
});
export const silentLog = newLog({}, () => undefined);
