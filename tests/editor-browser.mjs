// Run against a local production build with a separately installed Playwright.
// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node tests/editor-browser.mjs 3000
// Intercept all API traffic before navigation. No live stories or writes.
import assert from "node:assert/strict";

const port = Number(process.argv[2]);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const nodes = Array.from({ length: 10000 }, (_, i) => ({
    id: String(i), type: "story", title: "Story " + i, body: "Story", raw: "Story", created_at: "2024-01-01",
  }));
  let posted;
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/graph") return route.fulfill({ json: { nodes, edges: [] } });
    if (path === "/api/nodes") {
      posted = request.postDataJSON();
      return route.fulfill({ json: { node: { ...posted, body: posted.raw, id: "saved" }, edges: [] } });
    }
    return route.abort();
  });
  await page.route("**/brain-face.json", route => route.abort());
  await page.goto("http://127.0.0.1:" + port);
  await page.getByText("10000 nodes /", { exact: false }).waitFor();
  await button("+ add node").click();
  await button("+ add connection").click();
  assert.ok(await page.locator("option").count() <= 51);
  const area = page.getByPlaceholder("The full story, as long as it needs to be");
  for (const length of [60, 100000]) {
    const text = "H\u00e0 N\u1ed9i  ".repeat(Math.ceil(length / 8)).slice(0, length);
    await area.fill(text);
    await area.focus();
    await area.evaluate(element => {
      window.samples = [];
      window.paints = [];
      window.abort?.abort();
      window.abort = new AbortController();
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (entry.name === "keydown") window.paints.push(entry.duration);
        }
      });
      observer.observe({ type: "event", durationThreshold: 16 });
      window.abort.signal.addEventListener("abort", () => observer.disconnect());
      element.addEventListener("keydown", () => {
        const t = performance.now();
        element.addEventListener("input", () => window.samples.push(performance.now() - t), { once: true });
      }, { capture: true, signal: window.abort.signal });
    });
    for (let i = 0; i < 20; i++) {
      await page.keyboard.type("x");
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    await page.waitForTimeout(200);
    const { input, painted } = await page.evaluate(() => {
      window.abort.abort();
      return { input: window.samples, painted: window.paints };
    });
    const stats = values => {
      values.sort((a,b) => a - b);
      return { n: values.length, p50: values[Math.ceil(values.length / 2) - 1], p95: values[Math.ceil(values.length * .95) - 1] };
    };
    // Chrome omits fast events below its minimum threshold. Report observed count.
    console.log({ length, keyToInput: stats(input), keyToPaintAtLeast16ms: stats(painted) });
    assert.equal(input.length, 20);
    assert.equal(await area.inputValue(), text + "x".repeat(20));
    await page.keyboard.press("ControlOrMeta+z");
    const undone = await area.inputValue();
    assert.ok(undone.startsWith(text) && undone.length < text.length + 20);
  }
  const search = page.getByRole("searchbox").first();
  await search.fill("Story 9999");
  await search.press("Tab");
  await page.keyboard.type("Story 9999");
  assert.equal(await page.locator("select").inputValue(), "9999");
  await search.fill("Story 7500");
  assert.equal(await page.locator("select").inputValue(), "");
  await page.locator("select").selectOption("7500");
  await button("+ add connection").click();
  await page.getByRole("searchbox").last().fill("Story 8888");
  await page.locator("select").last().selectOption("8888");
  await button("remove").first().click();
  assert.equal(await search.inputValue(), "Story 8888");
  await page.getByPlaceholder("One line that names it").fill("New");
  await page.getByPlaceholder("Why do these connect? (required)").fill("Chosen.");
  await area.fill("");
  await area.focus();
  const session = await page.context().newCDPSession(page);
  for (const text of ["t", "to", "t\u00f4", "t\u00f4i"]) {
    await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  }
  const input = "t\u00f4i", pasted = "  tu\u1ed5i   ".repeat(12500);
  await session.send("Input.insertText", { text: input });
  await session.send("Input.insertText", { text: pasted });
  assert.equal(await area.inputValue(), input + pasted);
  await button("Add to the brain").click();
  await page.getByText("10001 nodes /", { exact: false }).waitFor();
  assert.deepEqual(posted, { title: "New", raw: input + pasted, connections: [{ targetId: "8888", why: "Chosen." }] });
  assert.deepEqual(errors, []);
  console.log("PASS typing, undo, IME, exact insert, keyboard search, target removal and save");

  // A delayed save must still enter the graph without closing a newer draft.
  const begin = async title => {
    await button("+ add node").click();
    await page.getByPlaceholder("One line that names it").fill(title);
    await area.fill("  " + title + "  ");
  };
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/api/nodes", async route => {
    const draft = route.request().postDataJSON();
    await held;
    await route.fulfill({ json: { node: { ...draft, body: draft.raw, id: "late" }, edges: [] } });
  }, { times: 1 });
  await begin("Earlier");
  const sent = page.waitForRequest(request => request.url().endsWith("/api/nodes"));
  await button("Add to the brain").click();
  await sent;
  const frozen = await area.isDisabled();
  await button("close").click();
  await begin("Still editing");
  release();
  await page.getByText("10002 nodes /", { exact: false }).waitFor();
  assert.equal(await area.count(), 1, "Late save closed the new draft");
  assert.equal(await area.inputValue(), "  Still editing  ");
  assert.ok(frozen, "Pending draft remained editable");
  await page.route("**/api/nodes", route => route.fulfill({ status: 503, json: { error: "Test failure" } }), { times: 1 });
  await button("Add to the brain").click();
  await page.getByText("Test failure").waitFor();
  assert.equal(await area.inputValue(), "  Still editing  ");
  assert.ok(await area.isEditable());
  assert.deepEqual(errors, []);
  console.log("PASS delayed success and failed retry preserve the newer draft");

  // A focus read can observe the saved node and a newer edit before POST resolves.
  const pending = new Promise(resolve => { release = resolve; });
  const committed = { id: "overlap", title: "Still editing", raw: "  Still editing  ", body: "Original" };
  await page.route("**/api/nodes", async route => {
    await pending;
    await route.fulfill({ json: { node: committed, edges: [] } });
  }, { times: 1 });
  await page.route("**/api/graph", route => route.fulfill({ json: {
    nodes: [...nodes, { ...committed, body: "Approved later" }], edges: [],
  } }), { times: 1 });
  const retry = page.waitForRequest(request => request.url().endsWith("/api/nodes"));
  await button("Add to the brain").click();
  await retry;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("10001 nodes /", { exact: false }).waitFor();
  release();
  await page.getByRole("heading", { name: "Still editing" }).waitFor();
  assert.equal(await page.getByText("Approved later", { exact: true }).count(), 1);
  assert.deepEqual(errors, []);
  console.log("PASS a late receipt preserves the more recent readable layer");
} finally {
  await browser.close();
}
