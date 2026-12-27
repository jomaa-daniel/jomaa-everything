export function plural(count, singular) {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}
