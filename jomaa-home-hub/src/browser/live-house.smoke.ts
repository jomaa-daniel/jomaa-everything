import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { chromium, type Page, type Route } from "playwright-core";
import { serve } from "../testing.js";
import { serveWeb } from "../web.js";

const liveApi = {
  health: "/healthz",
  login: "/api/login",
  logout: "/api/logout",
  targets: "/api/targets",
  inventory: "/api/devices",
  cameras: "/api/cameras",
};
const readPaths = new Set([...Object.values(liveApi), "/api/session", "/api/nodes", "/api/manage", "/api/prefetch"]);
readPaths.delete(liveApi.login);
readPaths.delete(liveApi.logout);
const targetState = /^\/api\/targets\/[^/]+\/state$/;
const cameraHistory = /^\/api\/cameras\/[^/]+\/history$/;
const networkTimeoutMs = 30_000;

function routeLabel(path: string): string {
  if (targetState.test(path)) return "/api/targets/{id}/state";
  if (cameraHistory.test(path)) return "/api/cameras/{id}/history";
  return path;
}

function configuredOrigin(): URL {
  const file = new URL("../../deploy.json", import.meta.url);
  const settings = JSON.parse(readFileSync(file, "utf8")) as { routes: Array<{ hostname: string; path?: string }> };
  const route = settings.routes.find((entry) => entry.path === undefined);
  assert.ok(route, "the hub deployment defines its public origin");
  return new URL(`https://${route.hostname}`);
}

function contact(origin: URL, path: string, init: RequestInit = {}) {
  return fetch(new URL(path, origin), { ...init, redirect: "error", signal: AbortSignal.timeout(networkTimeoutMs) });
}

function failureCode(error: unknown): string {
  const details = error instanceof Error ? (error.cause as { code?: string } | undefined) : undefined;
  return details?.code ?? (error instanceof Error ? error.name : "UnknownError");
}

async function proxyRead(
  route: Route,
  browserOrigin: string,
  liveOrigin: URL,
  authorization: string,
  diagnostic: (message: string) => void,
): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== browserOrigin) return route.abort("blockedbyclient");
  if (!url.pathname.startsWith("/api/")) return route.continue();
  if (request.method() === "POST" && url.pathname === "/api/clicks") return route.fulfill({ status: 204 });
  if (request.method() === "GET" && url.pathname === "/api/picos")
    return route.fulfill({ status: 503, json: { error: "USB Imaging is covered by the mock tests" } });
  if (request.method() === "GET" && url.pathname.startsWith(liveApi.cameras + "/") && !cameraHistory.test(url.pathname))
    return route.fulfill({ status: 404 });
  if (
    request.method() !== "GET" ||
    !(readPaths.has(url.pathname) || targetState.test(url.pathname) || cameraHistory.test(url.pathname))
  )
    return route.fulfill({ status: 403, json: { error: "Outside the live smoke checks" } });
  let response: Response;
  let body: string;
  try {
    response = await contact(liveOrigin, url.pathname + url.search, { headers: { Authorization: authorization } });
    body = await response.text();
  } catch (error) {
    const code = failureCode(error);
    diagnostic(`GET ${routeLabel(url.pathname)} failed (${code})`);
    return route.fulfill({ status: 502, json: { error: "Live read failed" } });
  }
  await route.fulfill({
    status: response.status,
    contentType: response.headers.get("content-type") ?? "application/json",
    body,
  });
}

async function openInventory(
  test: TestContext,
  page: Page,
  origin: string,
  path: string,
  readySelector: string,
  endpoints: readonly (string | RegExp)[],
): Promise<void> {
  const reads = endpoints.map(async (endpoint) => {
    const response = await page.waitForResponse((response) => {
      if (response.request().method() !== "GET") return false;
      const path = new URL(response.url()).pathname;
      return typeof endpoint === "string" ? path === endpoint : endpoint.test(path);
    });
    const label = routeLabel(new URL(response.url()).pathname);
    assert.ok(response.ok(), `GET ${label} returned HTTP ${response.status()}`);
    test.diagnostic(`GET ${label} returned HTTP ${response.status()}`);
  });
  await Promise.all([...reads, page.goto(origin + path)]);
  await page.locator(readySelector).waitFor();
}

assert.equal(process.env["JOMAA_LIVE_HUB"], "1", "set JOMAA_LIVE_HUB=1 to opt in to contacting the house");
const origin = configuredOrigin();

test("the deployed hub answers its public health check", async () => {
  const response = await contact(origin, liveApi.health);
  assert.ok(response.ok, `health check returned HTTP ${response.status}`);
  const result = (await response.json()) as { ok?: boolean };
  assert.equal(result.ok, true);
});

const password = process.env["JOMAA_HUB_PASSWORD"];
test(
  "candidate UI loads real device, camera and light inventory",
  { skip: !password && "Set JOMAA_HUB_PASSWORD to authenticate the live checks", timeout: 120_000 },
  async (context) => {
    const login = await contact(origin, liveApi.login, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    assert.ok(login.ok, `live sign-in returned HTTP ${login.status}`);
    const { token } = (await login.json()) as { token?: string };
    assert.ok(token, "login returned a session token");
    const Authorization = `Bearer ${token}`;
    try {
      const local = await serve((request, response) => {
        if (!serveWeb(request, response)) response.writeHead(404).end();
      });
      const browser = await chromium.launch({ channel: "chrome", headless: true });
      try {
        const session = await browser.newContext({ serviceWorkers: "block" });
        session.setDefaultTimeout(networkTimeoutMs * 2);
        await session.route("**/*", (route) =>
          proxyRead(route, local, origin, Authorization, context.diagnostic.bind(context)),
        );
        await session.routeWebSocket("**/*", (socket) => socket.close());
        const page = await session.newPage();
        let errors = 0;
        page.on("pageerror", () => errors++);
        await openInventory(context, page, local, "/lights", "#controller", [liveApi.targets, targetState]);
        await openInventory(context, page, local, "/manage", "#management", [liveApi.inventory]);
        await openInventory(context, page, local, "/cameras", "#content", [liveApi.cameras]);
        assert.equal(errors, 0, "the candidate pages throw no browser errors");
      } finally {
        await browser.close();
      }
    } finally {
      const logout = await contact(origin, liveApi.logout, { method: "POST", headers: { Authorization } });
      assert.ok(logout.ok, `live session logout returned HTTP ${logout.status}`);
    }
  },
);
