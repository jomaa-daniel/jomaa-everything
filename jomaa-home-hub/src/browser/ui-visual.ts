import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright-core";
import type { serveWeb } from "../web.js";
import { MockBrowser } from "./mock-browser.js";
import { visualModules, visualScenarios, type VisualScenario } from "./ui-visual-scenarios.js";

const mode = process.env["JOMAA_VISUAL_MODE"];
const output = process.env["JOMAA_VISUAL_OUTPUT"];
const webEntry = process.env["JOMAA_VISUAL_WEB_ENTRY"];
assert.ok(mode === "capture" || mode === "challenge", "JOMAA_VISUAL_MODE must be capture or challenge");
assert.ok(output, "JOMAA_VISUAL_OUTPUT must name an evidence directory");
await mkdir(output, { recursive: true });

let web: typeof serveWeb | undefined;
if (webEntry) {
  const version: unknown = await import(pathToFileURL(resolve(webEntry)).href);
  assert.ok(version && typeof version === "object" && "serveWeb" in version && typeof version.serveWeb === "function");
  web = version.serveWeb as typeof serveWeb;
}

const desktop = { width: 1440, height: 1000 };
const mobile = { width: 390, height: 844 };
const narrow = { width: 320, height: 720 };
const increasedZoom = 1.2;

async function capture(page: Page, name: string) {
  await page.evaluate("document.fonts.ready.then(() => undefined)");
  await page.screenshot({ path: join(output ?? "", name + ".png"), fullPage: true, animations: "disabled" });
}

async function assertViewport(page: Page, label: string) {
  const widths = await page.evaluate<{ width: number; scroll: number }>(
    "({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth })",
  );
  assert.ok(widths.scroll <= widths.width, `${label} overflows horizontally: ${widths.scroll}px > ${widths.width}px`);
}

async function reviewDialog(page: Page, config: NonNullable<VisualScenario["dialog"]>, filename: string) {
  const opener = page.locator(config.opener).first();
  await opener.focus();
  await opener.press("Enter");
  const dialog = page.locator(config.panel);
  await dialog.waitFor({ state: "visible" });
  await capture(page, filename);
  if (mode === "capture") return;
  await assertViewport(page, filename);
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(
    box &&
      viewport &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= viewport.width &&
      box.y + box.height <= viewport.height,
    `${filename} is clipped: ${JSON.stringify(box)} in ${JSON.stringify(viewport)}`,
  );
  for (const key of ["Tab", "Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    assert.equal(
      await dialog.and(page.locator(":focus-within")).count(),
      1,
      `${filename} must keep keyboard focus after ${key}`,
    );
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await opener.and(page.locator(":focus")).count(), 1, `${filename} must restore its opener`);
}

const scenarios: readonly VisualScenario[] =
  mode === "challenge"
    ? [
        ...visualScenarios,
        {
          name: "prototype-board",
          path: "/debug/prototype",
          ready: (page: Page) => page.locator("#prototype"),
          action: (page: Page) => page.locator("#prototype-signal"),
        },
      ]
    : visualScenarios;
const manifest: string[] = [];
const chromiumBrowser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const scenario of scenarios) {
    const variants =
      mode === "capture"
        ? [
            { label: "desktop", viewport: desktop, zoom: 1 },
            { label: "mobile", viewport: mobile, zoom: 1 },
          ]
        : [
            { label: "narrow", viewport: narrow, zoom: 1 },
            { label: "zoom", viewport: mobile, zoom: increasedZoom },
          ];
    for (const { label, viewport, zoom } of variants) {
      const filename = `${scenario.name}-${label}`;
      await test(filename, async () => {
        const browser = await MockBrowser.open({
          browser: chromiumBrowser,
          modules: visualModules(),
          viewport,
          ...(web && { serveWeb: web }),
        });
        const { page } = browser;
        const evidence = [filename + ".png"];
        page.setDefaultTimeout(7000);
        try {
          try {
            await page.goto(new URL(scenario.path, browser.origin).href);
            await scenario.enter?.(page);
            await scenario.ready(page).waitFor({ state: "visible" });
            if (zoom !== 1) await page.evaluate(`document.documentElement.style.zoom = ${zoom}`);
            if (mode === "challenge") {
              await assertViewport(page, filename);
              const action = scenario.action(page);
              await action.click({ trial: true });
              await action.focus();
              await page.keyboard.press("Shift+Tab");
              await page.keyboard.press("Tab");
              assert.equal(
                await action.and(page.locator(":focus")).count(),
                1,
                `${filename} primary control is missing from keyboard navigation`,
              );
            }
          } finally {
            await capture(page, filename);
          }
          if (scenario.dialog) {
            if (label === "mobile") await page.evaluate(`document.documentElement.style.zoom = ${increasedZoom}`);
            await reviewDialog(page, scenario.dialog, filename + "-dialog");
            evidence.push(filename + "-dialog.png");
          }
        } finally {
          await browser.close();
        }
        manifest.push(...evidence);
      });
    }
  }
  await test("every review scenario and viewport supplies evidence", async () => {
    assert.equal(manifest.length, (scenarios.length + scenarios.filter((scenario) => scenario.dialog).length) * 2);
    await writeFile(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  });
} finally {
  await chromiumBrowser.close();
}
