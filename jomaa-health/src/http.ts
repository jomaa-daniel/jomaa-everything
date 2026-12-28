import { renderPage, reportPath } from "./page.ts";
import { Status, type Report } from "./report.ts";

const securityHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
};

interface Representation {
  contentType: string;
  render: (report: Report, ttl: number) => string;
}

const formats = new Map<string, Representation>([
  ["/", { contentType: "text/html; charset=utf-8", render: renderPage }],
  [reportPath, { contentType: "application/json", render: (report) => JSON.stringify(report, null, 2) }],
]);

export async function serve(request: Request, ttl: number, read: (origin: string) => Promise<Report>) {
  const { origin, pathname } = new URL(request.url);
  const head = request.method === "HEAD";
  if (!head && request.method !== "GET") {
    return new Response("method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const format = formats.get(pathname);
  if (!format) return new Response(head ? null : "not found", { status: 404 });
  const report = await read(origin);
  return new Response(head ? null : format.render(report, ttl), {
    status: report.status === Status.Failed ? 503 : 200,
    headers: { ...securityHeaders, "Content-Type": format.contentType },
  });
}
