import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright-core";

export interface MockRequest {
  readonly method: string;
  readonly url: URL;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
}

export interface MockResponse {
  status?: number;
  json?: unknown;
  body?: string;
  headers?: Readonly<Record<string, string>>;
}

export interface MockRoute {
  readonly method?: string;
  readonly path: string | RegExp;
  respond(request: MockRequest): MockResponse | Promise<MockResponse>;
}

export interface MockModule {
  readonly name: string;
  readonly routes: readonly MockRoute[];
}

interface BrowserOptions {
  modules?: readonly MockModule[];
  path?: string;
  viewport?: { width: number; height: number };
  serveWeb?: (request: IncomingMessage, response: ServerResponse) => boolean;
  browser?: Browser;
}

const ownerScopes = ["manage", "devices", "lights", "cameras"];

/** Session and shell endpoints for UI scenarios. Each browser gets its own authentication state. */
export function mockHubSession({ signedIn: initial = true, owner = true, scopes = ownerScopes } = {}): MockModule {
  let signedIn = initial;
  const session = { owner, scopes };
  return {
    name: "hub session",
    routes: [
      {
        method: "GET",
        path: "/api/session",
        respond: () => (signedIn ? { json: session } : { status: 401, json: { error: "Sign in required" } }),
      },
      {
        method: "POST",
        path: "/api/login",
        respond() {
          signedIn = true;
          return { json: session };
        },
      },
      {
        method: "POST",
        path: "/api/logout",
        respond() {
          signedIn = false;
          return { json: { ok: true } };
        },
      },
      { method: "GET", path: "/api/nodes", respond: () => ({ json: { owner, nodes: [], routing: {} } }) },
      { method: "GET", path: "/api/prefetch", respond: () => ({ json: { pages: [], concurrency: 1 } }) },
      { method: "POST", path: "/api/clicks", respond: () => ({ status: 204 }) },
    ],
  };
}

function requestBody(body: string | null, contentType: string | undefined): unknown {
  if (body === null) return null;
  return contentType?.startsWith("application/json") ? (JSON.parse(body) as unknown) : body;
}

/** Dispatches only declared routes and records every request reaching a mock module. */
export class MockNetwork {
  #modules: MockModule[];
  #requests: MockRequest[] = [];
  #issues: string[] = [];

  constructor(modules: readonly MockModule[]) {
    this.#modules = [...modules].reverse();
  }

  get requests(): readonly MockRequest[] {
    return this.#requests;
  }

  use(module: MockModule): void {
    this.#modules.unshift(module);
  }

  assertComplete(): void {
    assert.deepEqual(this.#issues, [], "unexpected networking in the mock browser");
  }

  block(method: string, url: URL): void {
    this.#issues.push(`Blocked ${method} ${url.origin}${url.pathname}`);
  }

  async dispatch(request: MockRequest): Promise<MockResponse> {
    this.#requests.push(request);
    const { method, url } = request;
    for (const module of this.#modules) {
      const route = module.routes.find(
        (route) =>
          (route.method === undefined || route.method === method) &&
          (typeof route.path === "string" ? route.path === url.pathname : url.pathname.search(route.path) !== -1),
      );
      if (!route) continue;
      try {
        return await route.respond(request);
      } catch (error) {
        this.#issues.push(`${module.name} failed for ${method} ${url.pathname}`);
        throw error;
      }
    }
    this.#issues.push(`Unmocked ${method} ${url.pathname}`);
    return { status: 501, json: { error: "No mock response configured" } };
  }
}

async function intercept(route: Route, origin: string, network: MockNetwork): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());
  const method = request.method();
  if (url.origin !== origin) {
    network.block(method, url);
    await route.abort("blockedbyclient");
    return;
  }
  if (!url.pathname.startsWith("/api/")) {
    await route.continue();
    return;
  }
  const headers = request.headers();
  try {
    const response = await network.dispatch({
      method,
      url,
      headers,
      body: requestBody(request.postData(), headers["content-type"]),
    });
    await route.fulfill(response);
  } catch {
    await route.abort("failed").catch(() => {});
  }
}

/** Loads the built pages in Chrome and replaces their network API with test modules. */
export class MockBrowser {
  private constructor(
    readonly page: Page,
    readonly origin: string,
    readonly network: MockNetwork,
    private readonly dispose: () => Promise<void>,
    private readonly pageErrors: readonly string[],
  ) {}

  static async open(options: BrowserOptions = {}): Promise<MockBrowser> {
    const site = options.serveWeb ?? (await import("../web.js")).serveWeb;
    const server = createServer((request, response) => {
      if (site(request, response)) return;
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    const dispose = async () => {
      try {
        await context?.close();
      } finally {
        try {
          if (!options.browser) await browser?.close();
        } finally {
          const closed = new Promise<void>((resolve, reject) => {
            server.close((reason) => {
              if (reason) reject(reason);
              else resolve();
            });
          });
          server.closeAllConnections();
          await closed;
        }
      }
    };
    const network = new MockNetwork([mockHubSession(), ...(options.modules ?? [])]);
    try {
      browser = options.browser ?? (await chromium.launch({ channel: "chrome", headless: true }));
      context = await browser.newContext({
        viewport: options.viewport ?? { width: 1100, height: 900 },
        serviceWorkers: "block",
      });
      await context.route("**/*", (route) => intercept(route, origin, network));
      await context.routeWebSocket("**/*", async (route) => {
        network.block("WEBSOCKET", new URL(route.url()));
        await route.close();
      });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      if (options.path) await page.goto(new URL(options.path, origin).href);
      return new MockBrowser(page, origin, network, dispose, pageErrors);
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.dispose();
    this.network.assertComplete();
    assert.deepEqual(this.pageErrors, [], "unexpected browser errors");
  }
}
