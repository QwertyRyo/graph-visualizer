import { expect, test, type Locator, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { traverseOpening } from "../../src/editor/sandbox/languages.ts";

// Python in the sandbox iframe, through the real app: the template animates, runaway programs are
// stopped, and user code can't reach storage, the app or the network. Every network attempt is
// aimed at a local server that counts what reaches it, so "blocked" means nothing arrived.

const v = (id: string, label: string, isRoot = false) => ({ id, label, x: Number(id) * 120, y: 300, color: "#fb923c", isRoot });
const e = (id: string, source: string, target: string) => ({ id, source, target, weight: 1, color: "#94a3b8" });
const SQUARE = {
  version: 1,
  directed: false,
  weighted: false,
  indexMode: "alpha",
  nodes: [v("1", "A", true), v("2", "B"), v("3", "C"), v("4", "D"), v("5", "E")],
  edges: [e("e1", "1", "2"), e("e2", "1", "3"), e("e3", "2", "4"), e("e4", "3", "4")],
};

let server: Server;
let hits: string[] = [];
let target = "";

test.beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.end("reached");
  });
  server.on("upgrade", (request, socket) => {
    hits.push(`UPGRADE ${request.url}`);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
test.beforeEach(() => {
  hits = [];
});

// The sandbox runs the module, then calls traverse(graph, start). These probes are scripts, so
// unless they define traverse, the locked frame with an empty body is added: their top-level code
// still runs first. (Code without the frame isn't loaded: the editor starts over from it.)
const PYTHON_OPENING = traverseOpening("python");
const withTraverse = (source: string) => (source.includes(PYTHON_OPENING) ? source : `${source}\n\n${PYTHON_OPENING}\n`);

// opens the app with the square and the given Python draft, and the code panel open
async function openWithCode(page: Page, source: string, options: { asIs?: boolean } = {}) {
  await page.addInitScript(
    ({ doc, code }) => {
      // init scripts run in every frame; storage only exists in the app's
      if (location.port !== "5173") return;
      localStorage.setItem("graph-visualizer:draft", JSON.stringify({ title: "Square", doc, graphId: null, dirty: false }));
      localStorage.setItem("graph-visualizer:code:python", code);
    },
    { doc: SQUARE, code: options.asIs ? source : withTraverse(source) },
  );
  await page.goto("/");
  await page.getByRole("button", { name: /Algorithms/ }).click();
  await page.getByRole("menuitemradio", { name: "Custom code…" }).click();
  return page.getByRole("complementary", { name: "Custom code" });
}

// types over the code in the editor itself
async function replaceCode(page: Page, source: string) {
  await page.getByRole("complementary", { name: "Custom code" }).getByRole("textbox").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(withTraverse(source));
}

async function run(page: Page) {
  const panel = page.getByRole("complementary", { name: "Custom code" });
  await panel.getByRole("button", { name: "Run", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Run", exact: true })).toBeVisible({ timeout: 60_000 });
  // read what's there now: a missing console or detail would otherwise be waited for
  const text = async (locator: Locator) => ((await locator.count()) > 0 ? await locator.first().innerText() : "");
  const report = panel.locator("[aria-live=polite]").filter({ has: page.locator("p.font-semibold") });
  return {
    title: (await text(report.locator("p.font-semibold"))).toLowerCase(),
    console: (await text(panel.getByRole("region", { name: "Console output" }).locator("pre"))).split("\n").filter((line) => line !== ""),
    detail: await text(report.locator("div > pre")),
  };
}

test("a BFS program animates", async ({ page }) => {
  const { REFERENCE_PROGRAMS } = await import("../unit/referencePrograms.ts");
  await openWithCode(page, REFERENCE_PROGRAMS.python.bfs);
  const result = await run(page);
  expect(result.title).toContain("done");
  expect(result.title).toContain("10 steps");
  await expect(page.getByRole("region", { name: "Custom code playback" })).toBeVisible();
  await page.getByRole("button", { name: "Step forward" }).click();
  await expect(page.getByText(/^Start at A$/i)).toBeVisible();
});

test("the Code tab on the right slides the editor out and back", async ({ page }) => {
  await page.goto("/");
  const tab = page.getByRole("button", { name: "Code", exact: true });
  const drawer = page.getByRole("complementary", { name: "Custom code" });
  await expect(tab).toHaveAttribute("aria-expanded", "false");
  await expect(drawer).toBeHidden();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-expanded", "true");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("radio", { name: "Python" })).toBeVisible();
  await tab.click();
  await expect(drawer).toBeHidden();
});

test("the function header can't be deleted", async ({ page }) => {
  await openWithCode(page, `${PYTHON_OPENING}\n`, { asIs: true });
  const editor = page.getByRole("complementary", { name: "Custom code" }).getByRole("textbox");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await expect(editor).toContainText("def traverse(graph, start):");
  // the graph's description and the header are marked as locked
  await expect(page.locator(".cm-locked-line").first()).toHaveText("# graph: the graph you drew.");
  await expect(page.locator(".cm-locked-line", { hasText: "def traverse(graph, start):" })).toHaveCount(1);
  await expect(editor).toContainText("discovered = [False] * graph.n");
});

test("traverse() runs on the graph the user drew, from its root", async ({ page }) => {
  await openWithCode(page, `${PYTHON_OPENING}\n    print(graph.n, graph.m, graph.labels[start])\n`, { asIs: true });
  expect((await run(page)).console).toEqual(["5 4 A"]);
});

test("an endless loop stops at the time limit, and the next run works", async ({ page }) => {
  await openWithCode(page, "print('before')\nwhile True:\n    pass\n");
  const stopped = await run(page);
  expect(stopped.title).toContain("time limit");
  expect(stopped.console).toContain("before");

  await replaceCode(page, "print('again')");
  const again = await run(page);
  expect(again.console).toEqual(["again"]);
});

test("a memory blowup raises MemoryError at the cap, on its line", async ({ page }) => {
  await openWithCode(page, "blocks = []\nwhile True:\n    blocks.append(bytearray(50_000_000))\n");
  const result = await run(page);
  expect(result.title).toContain("error on line 3");
  expect(result.detail).toContain("MemoryError");
});

test("Stop ends a run", async ({ page }) => {
  const panel = await openWithCode(page, "while True:\n    pass\n");
  await panel.getByRole("button", { name: "Run", exact: true }).click();
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByText(/^Stopped$/i)).toBeVisible();
});

test("one run leaves nothing for the next", async ({ page }) => {
  await openWithCode(page, "import builtins\nbuiltins.secret = 1\nopen('/tmp/left-behind', 'w').write('x')\nprint('wrote')");
  expect((await run(page)).console).toEqual(["wrote"]);
  await replaceCode(page, "import builtins, os\nprint(hasattr(builtins, 'secret'), os.path.exists('/tmp/left-behind'))");
  expect((await run(page)).console).toEqual(["False False"]);
});

test("user code reaches no storage, no app and no network", async ({ page }) => {
  const program = `
import asyncio
import js
from pyodide.ffi import create_proxy

async def attempt(name, action):
    try:
        await action()
        print(name, "OPEN")
    except Exception as error:
        print(name, "blocked")

def sync(action):
    async def wrapped():
        return action()
    return wrapped

def xhr(url):
    request = js.XMLHttpRequest.new()
    request.open("GET", url, False)
    request.send()
    return request.status

# WebSocket and EventSource report a refusal later, as an error event
def connection(make):
    async def wait():
        future = asyncio.get_event_loop().create_future()
        settle = lambda outcome: future.done() or future.set_result(outcome)
        on_open = create_proxy(lambda event: settle("open"))
        on_error = create_proxy(lambda event: settle("error"))
        target = make()
        target.addEventListener("open", on_open)
        target.addEventListener("error", on_error)
        outcome = await asyncio.wait_for(future, 5)
        target.close()
        if outcome != "open":
            raise ConnectionError(outcome)
    return wait

websocket = connection(lambda: js.WebSocket.new("${target.replace("http", "ws")}/socket"))
event_source = connection(lambda: js.EventSource.new("${target}/events"))

for url in ["${target}/fetch", "http://localhost:5173/", "http://169.254.169.254/latest/meta-data/"]:
    await attempt("fetch " + url, lambda: js.fetch(url))
await attempt("xhr", sync(lambda: xhr("${target}/xhr")))
await attempt("websocket", websocket)
await attempt("eventsource", event_source)
await attempt("loadPackage", lambda: js.pyodide.loadPackage("${target}/package.whl") if hasattr(js, "pyodide") else js.fetch("${target}/package.whl"))
await attempt("eval import()", sync(lambda: js.eval("import('${target}/module.js')")))
await attempt("indexedDB", sync(lambda: js.indexedDB.open("steal")))
await attempt("origin private file system", lambda: js.navigator.storage.getDirectory())
await attempt("cache storage", lambda: js.caches.open("steal"))
await attempt("parent document", sync(lambda: js.parent.document.cookie))
print("origin", js.self.origin)
print("importScripts", hasattr(js, "importScripts") and js.importScripts is not None)
print("missing", [name for name in ["document", "RTCPeerConnection", "localStorage"] if not hasattr(js, name)])
print("location", js.location.href.startswith("blob:"), "#" in js.location.href)
`;
  await openWithCode(page, program);
  const { console: lines } = await run(page);
  // give anything that slipped out a moment to arrive
  await page.waitForTimeout(1_000);

  expect(lines.filter((line) => line.endsWith(" OPEN"))).toEqual([]);
  expect(lines.filter((line) => line.endsWith(" blocked"))).toHaveLength(12);
  expect(lines).toContain("origin null");
  expect(lines).toContain("importScripts False");
  expect(lines).toContain("missing ['document', 'RTCPeerConnection', 'localStorage']");
  expect(lines).toContain("location True False");
  expect(hits).toEqual([]);
});

test("the sandbox page keeps no token in its URL and the app's sign-in is untouched", async ({ page }) => {
  await openWithCode(page, "print('hi')");
  expect((await run(page)).console).toEqual(["hi"]);
  const frame = page.frames().find((f) => f.url().startsWith("http://localhost:5174"));
  expect(frame?.url()).toBe("http://localhost:5174/");
  // the app's own storage still works: nothing in the sandbox could touch it
  expect(await page.evaluate(() => localStorage.getItem("graph-visualizer:draft"))).toContain("Square");
});

test("a sandbox iframe that navigates away is replaced", async ({ page }) => {
  await openWithCode(page, "print('first')");
  expect((await run(page)).console).toEqual(["first"]);
  await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>("iframe[data-testid=python-sandbox]")!;
    iframe.src = "http://localhost:5174/?stand-in";
  });
  // the app drops the navigated frame, and the next run builds a new one
  await expect(page.locator("iframe[data-testid=python-sandbox]")).toHaveCount(0);
  expect((await run(page)).console).toEqual(["first"]);
  await expect(page.locator("iframe[data-testid=python-sandbox]")).toHaveCount(1);
});
