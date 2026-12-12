import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { openPage, waitForHydration } from "./github.ts";
import { builtPages, dist, serveDist } from "./static-server.ts";
import type { StaticServer } from "./static-server.ts";

let browser: Browser | undefined;
let site: StaticServer | undefined;

before(async () => {
  site = await serveDist();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await site?.close();
});

const open = async (origin: string, path: string, viewport = { width: 1440, height: 900 }): Promise<{ readonly page: Page; readonly problems: string[] }> => {
  assert.ok(browser);
  const page = await openPage(browser, { viewport });
  // The packages page asks each registry for its latest version. The test blocks the requests, so it needs no network.
  await page.route(/^https:\/\/(?!api\.github\.com\/)/, (route) => route.abort());
  const problems: string[] = [];
  page.on("console", (message) => {
    if ((message.type() === "error" || message.type() === "warning") && !message.text().includes("ERR_FAILED") && !message.text().includes("No available adapters")) problems.push(`${path}: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`${path}: ${error.message}`));
  await page.goto(`${origin}${path}`);
  await waitForHydration(page);
  return { page, problems };
};

const packageManagerTabs = '.tabs[data-sync-key="package-manager"]';

const selectedTabs = async (page: Page): Promise<string[]> => [...new Set(await page.locator(`${packageManagerTabs} [role="tab"][aria-selected="true"]`).allTextContents())];

describe("the layout of the site", () => {
  test("hydrates each page with no error and no mismatch", async () => {
    assert.ok(site);
    const problems: string[] = [];
    for (const file of await builtPages()) {
      if (file.endsWith("/404.html")) continue;
      const opened = await open(site.origin, file.slice(dist.length - 1).replace(/index\.html$/, ""));
      problems.push(...opened.problems);
      await opened.page.close();
    }
    assert.deepEqual(problems, []);
  });

  test("link Edit page to the source of the page, and Report issue to a new issue", async () => {
    assert.ok(site);
    const { page: docs } = await open(site.origin, "/docs/quick-start/");
    assert.equal(await docs.getAttribute(".page-actions a:has-text('Edit page')", "href"), "https://github.com/Hebilicious/acidcat/edit/main/site/content/docs/quick-start.md");
    assert.match((await docs.getAttribute(".page-actions a:has-text('Report issue')", "href")) ?? "", /^https:\/\/github\.com\/Hebilicious\/acidcat\/issues\/new\?title=Site%3A\+Quick\+start/);
    await docs.close();
    const { page: spec } = await open(site.origin, "/spec/catalog/");
    assert.equal(await spec.getAttribute(".page-actions a:has-text('Edit page')", "href"), "https://github.com/Hebilicious/acidcat/edit/main/spec/catalog.md");
    await spec.close();
  });

  test("change the page with no new document, with the sidebar and the table of contents of the new page", async () => {
    assert.ok(site);
    const { page, problems } = await open(site.origin, "/docs/");
    await page.evaluate(() => document.documentElement.setAttribute("data-same-document", ""));
    await page.click(".sidebar-pane a[href='/docs/quick-start/']");
    await page.waitForFunction(() => document.title === "Quick start | AcidCat");
    assert.equal(await page.getAttribute(".sidebar-pane a[aria-current='page']", "href"), "/docs/quick-start/");
    assert.ok((await page.locator(".toc a[href='#1-install']").count()) === 1);
    await page.click(".site-links a[href='/spec/']");
    await page.waitForFunction(() => document.querySelector(".page")?.getAttribute("data-section") === "spec");
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("data-same-document")), true);
    assert.deepEqual(problems, []);
    await page.close();
  });

  test("before any module script runs, a click and the arrow keys select a tab in each group with the same sync key, and store the choice", async () => {
    assert.ok(site && browser);
    const page = await openPage(browser, { viewport: { width: 1440, height: 900 } });
    await page.route(/\/assets\/[^/]+\.js$/, (route) => route.abort());
    await page.goto(`${site.origin}/docs/quick-start/`, { waitUntil: "domcontentloaded" });
    const tabs = page.locator(packageManagerTabs).first().locator('[role="tab"]');
    await tabs.nth(1).click();
    assert.deepEqual(await selectedTabs(page), ["npm"]);
    await page.keyboard.press("ArrowRight");
    assert.deepEqual(await selectedTabs(page), ["yarn"]);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "yarn");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    assert.deepEqual(await selectedTabs(page), ["bun"]);
    assert.equal(await page.evaluate(() => localStorage.getItem("acidcat-tabs:package-manager")), "bun");
    assert.equal(await page.evaluate(() => document.querySelector("#app")?.hasAttribute("data-v-app")), false, "no module script ran");
    await page.close();
  });

  for (const hydrated of [false, true]) {
    test(`keep the selected language tab in place ${hydrated ? "after" : "before"} hydration`, async () => {
      assert.ok(site && browser);
      const page = await openPage(browser, { viewport: { width: 1440, height: 1200 } });
      if (!hydrated) await page.route(/\/assets\/[^/]+\.js$/, (route) => route.abort());
      await page.goto(`${site.origin}/docs/concepts/catalog/`);
      if (hydrated) await waitForHydration(page);
      const groups = page.locator('.tabs[data-sync-key="catalog-language"]');
      const list = groups.nth(1).getByRole("tablist");
      await list.evaluate(async (element) => {
        await document.fonts.ready;
        element.scrollIntoView({ block: "center", behavior: "instant" });
      });
      const top = () => list.evaluate(async (element) => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        return element.getBoundingClientRect().top;
      });
      for (const name of (await list.getByRole("tab").allTextContents()).reverse()) {
        const before = await top();
        await list.getByRole("tab", { name, exact: true }).click();
        assert.equal(await groups.first().getByRole("tab", { selected: true }).textContent(), name);
        assert.ok(Math.abs((await top()) - before) <= 1, `the tab bar moved on ${name}`);
      }
      await page.close();
    });
  }

  test("restore the tab that the reader chose by its label, switch the groups with the same sync key together, and keep the choice from page to page", async () => {
    assert.ok(site);
    const { page, problems } = await open(site.origin, "/docs/quick-start/");
    await page.evaluate(() => localStorage.setItem("acidcat-tabs:package-manager", "yarn"));
    await page.reload();
    await waitForHydration(page);
    await page.waitForFunction((selector) => [...document.querySelectorAll(selector)].every((tab) => tab.textContent === "yarn"), `${packageManagerTabs} [aria-selected="true"]`);
    await page.locator(packageManagerTabs).first().getByRole("tab", { name: "npm", exact: true }).click();
    assert.deepEqual(await selectedTabs(page), ["npm"]);
    assert.equal(await page.evaluate(() => localStorage.getItem("acidcat-tabs:package-manager")), "npm");
    await page.click(".sidebar-pane a[href='/docs/guides/write-a-catalog/']");
    await page.waitForFunction(() => document.title === "Write a catalog | AcidCat");
    await page.waitForFunction((selector) => [...document.querySelectorAll(selector)].every((tab) => tab.textContent === "npm"), `${packageManagerTabs} [aria-selected="true"]`);
    assert.deepEqual(problems, []);
    await page.close();
  });

  test("start the tabs of a page after a page change from the homepage", async () => {
    assert.ok(site);
    const { page, problems } = await open(site.origin, "/");
    await page.evaluate(() => document.querySelector<HTMLAnchorElement>('a[href="/docs/quick-start/"]')?.click());
    await page.waitForFunction(() => document.title === "Quick start | AcidCat");
    const tabs = page.locator('[role="tablist"]').first().locator('[role="tab"]');
    await tabs.nth(1).click();
    assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
    assert.deepEqual(problems, []);
    await page.close();
  });

  test("start the tabs of a page after a page change", async () => {
    assert.ok(site);
    const { page, problems } = await open(site.origin, "/docs/");
    await page.click(".sidebar-pane a[href='/docs/quick-start/']");
    await page.waitForFunction(() => document.title === "Quick start | AcidCat");
    const tabs = page.locator('[role="tablist"]').first().locator('[role="tab"]');
    await tabs.nth(1).click();
    assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
    assert.deepEqual(problems, []);
    await page.close();
  });
});
