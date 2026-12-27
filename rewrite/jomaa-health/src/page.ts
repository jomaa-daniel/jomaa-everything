import { Status, type Report, type Result } from "./report.ts";

export const reportPath = "/checks.json";
const presentation: Record<Status, { label: string; headline: string }> = {
  [Status.Working]: { label: "Working", headline: "Everything on jomaa.org is reachable" },
  [Status.Degraded]: { label: "Degraded", headline: "Some devices on jomaa.org are not answering" },
  [Status.Failed]: { label: "Failing", headline: "Part of jomaa.org is not working" },
};

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function row(r: Result): string {
  return `<tr class="${r.status}">
  <td><span class="dot" aria-hidden="true"></span><span class="sr">${presentation[r.status].label}</span></td>
  <td><a href="${escape(r.url)}">${escape(r.name)}</a></td>
  <td>${escape(r.detail)}</td>
  <td class="ms">${r.ms} ms</td>
</tr>`;
}

function section([name, results]: [string, Result[]]) {
  return `<section>
<h2>${escape(name)}</h2>
<table>
<tbody>
${results.map(row).join("\n")}
</tbody>
</table>
</section>`;
}

function summarize(results: Result[]) {
  const groups = new Map<string, Result[]>();
  const counts = { [Status.Working]: 0, [Status.Degraded]: 0, [Status.Failed]: 0 };
  for (const result of results) {
    counts[result.status]++;
    const group = groups.get(result.group);
    if (group) group.push(result);
    else groups.set(result.group, [result]);
  }
  return { counts, sections: [...groups].map(section).join("\n") };
}

export function renderPage(report: Report, ttlSeconds: number): string {
  const { counts, sections } = summarize(report.results);
  const checked = new Date(report.checkedAt).toISOString().replace("T", " ").slice(0, 19);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${presentation[report.status].label} · jomaa.org health</title>
<style>
:root { color-scheme: light dark; --ok: #1a7f37; --warn: #b7791f; --fail: #cf222e; --muted: #6e7781; --line: #d0d7de55; }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 60rem; padding: 2rem 1rem 4rem; font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
header { display: flex; gap: 1rem; align-items: center; padding: 1.25rem; border-radius: 12px; color: #fff; background: var(--${report.status}); }
header h1 { margin: 0; font-size: 1.3rem; }
header p { margin: 0.2rem 0 0; opacity: 0.9; }
h2 { margin: 2rem 0 0.5rem; font-size: 1rem; }
table { width: 100%; border-collapse: collapse; }
td { padding: 0.45rem 0.5rem; border-top: 1px solid var(--line); vertical-align: top; }
td:first-child { width: 1.5rem; }
td:nth-child(2) { width: 34%; overflow-wrap: anywhere; }
td.ms { width: 5.5rem; text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
a { color: inherit; }
.dot { display: inline-block; width: 0.7rem; height: 0.7rem; margin-top: 0.3rem; border-radius: 50%; }
.ok .dot { background: var(--ok); } .warn .dot { background: var(--warn); } .fail .dot { background: var(--fail); }
.warn td:nth-child(3) { color: var(--warn); } .fail td:nth-child(3) { color: var(--fail); font-weight: 600; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
footer { margin-top: 2rem; color: var(--muted); font-size: 0.85rem; }
</style>
</head>
<body>
<header>
<div>
<h1>${presentation[report.status].headline}</h1>
<p>${counts[Status.Working]} working · ${counts[Status.Degraded]} degraded · ${counts[Status.Failed]} failing</p>
</div>
</header>
${sections}
<footer>Checked ${checked} UTC from Cloudflare. Reload after ${ttlSeconds} s to check again. Download <a href="${reportPath}">${reportPath}</a>.</footer>
</body>
</html>
`;
}
