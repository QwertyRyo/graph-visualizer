import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadPyodide, type PyodideInterface } from "pyodide";
import { PYODIDE_VERSION, sandboxHeaders } from "../../sandbox/site";
import { addEdge, addNode, setRoot } from "../../src/domain/graph/ops";
import { emptyGraph, type GraphDoc } from "../../src/domain/graph/schema";
import { stateAt, type Step } from "../../src/domain/graph/traversal";
import { customTraversal, EVENT_PREFIX, MAX_STEPS, parseOutput, serializeGraph } from "../../src/domain/sandbox/protocol";
import { REFERENCE_PROGRAMS } from "./referencePrograms";
import { compareWithBuiltIn, PARITY_GRAPHS } from "./parity";

// n vertices named A, B, C… joined by edges given as "AB" pairs, rooted at A
function graph(n: number, pairs: string[], directed = false): GraphDoc {
  let doc: GraphDoc = { ...emptyGraph(), directed };
  for (let i = 0; i < n; i++) doc = addNode(doc, { x: i, y: 0 });
  for (const [a, b] of pairs) doc = addEdge(doc, id(doc, a), id(doc, b));
  return setRoot(doc, id(doc, "A"), true);
}
const id = (doc: GraphDoc, label: string) => doc.nodes.find((v) => v.label === label)!.id;
const event = (body: object) => EVENT_PREFIX + JSON.stringify(body);
const kindAndNode = (doc: GraphDoc, steps: Step[]) => {
  const label = new Map(doc.nodes.map((n) => [n.id, n.label]));
  return steps.filter((s) => s.kind !== "log").map((s) => `${s.kind}:${label.get(s.node)}`);
};

// a square with a tail and a vertex on its own
const SQUARE = graph(6, ["AB", "AC", "BD", "CD", "DE"]);
const DIRECTED = graph(5, ["AB", "BC", "CA", "CD", "ED"], true);

test.describe("parseOutput", () => {
  test("turns events into steps and other lines into console output", () => {
    const parsed = parseOutput(["hello", event({ e: "discover", v: 0 }), event({ e: "discover", v: 1, from: 0 }), event({ e: "visit", v: 0 })], SQUARE);
    expect(parsed.error).toBeNull();
    expect(parsed.console).toEqual(["hello"]);
    expect(kindAndNode(SQUARE, parsed.steps)).toEqual(["discover:A", "discover:B", "visit:A"]);
    expect(parsed.steps[1]).toMatchObject({ kind: "discover", parent: id(SQUARE, "A"), edge: SQUARE.edges[0].id });
  });

  test("relax works out whether the path is shorter, from the steps before it", () => {
    const parsed = parseOutput(
      [event({ e: "discover", v: 0, d: 0 }), event({ e: "relax", u: 0, v: 1, d: 5 }), event({ e: "relax", u: 0, v: 1, d: 7 })],
      SQUARE,
    );
    expect(parsed.steps[0]).toMatchObject({ kind: "discover", distance: 0 });
    expect(parsed.steps[1]).toMatchObject({ kind: "relax", before: Infinity, after: 5, improved: true });
    expect(parsed.steps[2]).toMatchObject({ kind: "relax", before: 5, after: 7, improved: false });
  });

  test("a null distance is infinity", () => {
    const parsed = parseOutput([event({ e: "dist", v: 4, d: null })], SQUARE);
    expect(parsed.steps[0]).toMatchObject({ kind: "distance", value: Infinity });
  });

  for (const [line, message] of [
    [event({ e: "visit", v: 6 }), "vertex 6 doesn't exist: vertices are numbered 0 to 5"],
    [event({ e: "tree", u: 0, v: 3 }), "there's no edge A–D"],
    [event({ e: "teleport", v: 0 }), 'unknown event "teleport"'],
    [event({ e: "visit", v: "0" }), 'visit event has "v"'],
    [`${EVENT_PREFIX}{not json`, "the event isn't valid JSON"],
  ]) {
    test(`stops at a bad event: ${message}`, () => {
      const parsed = parseOutput([event({ e: "visit", v: 0 }), line], SQUARE);
      expect(parsed.steps).toHaveLength(1);
      expect(parsed.error).toContain(`Output line 2: ${message}`);
    });
  }

  test("an edge in a directed graph only goes one way", () => {
    expect(parseOutput([event({ e: "tree", u: 0, v: 1 })], DIRECTED).error).toBeNull();
    expect(parseOutput([event({ e: "tree", u: 1, v: 0 })], DIRECTED).error).toContain("there's no edge B→A");
  });

  test(`stops after ${MAX_STEPS.toLocaleString("en-US")} steps`, () => {
    const lines = Array.from({ length: MAX_STEPS + 5 }, () => event({ e: "visit", v: 0 }));
    const parsed = parseOutput(lines, SQUARE);
    expect(parsed.steps).toHaveLength(MAX_STEPS);
    expect(parsed.error).toContain("Stopped after");
  });

  test("log text is cut to 200 characters", () => {
    const parsed = parseOutput([event({ e: "log", text: "x".repeat(500) })], SQUARE);
    expect(parsed.steps[0]).toMatchObject({ kind: "log" });
    expect((parsed.steps[0] as { text: string }).text).toHaveLength(200);
  });
});

test.describe("stateAt for custom runs", () => {
  test("tree edges close their ends like the built-in spanning trees; distances and logs apply", () => {
    const parsed = parseOutput(
      [
        event({ e: "tree", u: 0, v: 1 }),
        event({ e: "reject", u: 0, v: 2 }),
        event({ e: "dist", v: 3, d: 7 }),
        event({ e: "dist", v: 4, d: 2, from: 3 }),
        event({ e: "log", text: "done" }),
      ],
      SQUARE,
    );
    const state = stateAt(customTraversal(parsed.steps), parsed.steps.length);
    // the tree edge, and D–E: the shortest path to E so far
    expect([...state.treeEdges].sort()).toEqual([SQUARE.edges[0].id, SQUARE.edges[4].id].sort());
    expect([...state.rejectedEdges]).toEqual([SQUARE.edges[1].id]);
    expect(Object.fromEntries([...state.status].map(([vertex, status]) => [SQUARE.nodes.find((n) => n.id === vertex)!.label, status]))).toEqual({
      A: "closed",
      B: "closed",
      E: "open",
    });
    expect(state.distance.get(id(SQUARE, "D"))).toBe(7);
    expect(state.distance.get(id(SQUARE, "E"))).toBe(2);
    expect(state.step).toMatchObject({ kind: "log", text: "done" });
    // the visit order lists vertices as they first got a marker
    expect(state.order.map((vertex) => SQUARE.nodes.find((n) => n.id === vertex)!.label)).toEqual(["A", "B", "E"]);
  });
});

test.describe("Python programs", () => {
  let pyodide: PyodideInterface;
  test.beforeAll(async () => {
    // Pyodide guesses its own directory from a stack trace, which the test transform moves
    pyodide = await loadPyodide({ indexURL: fileURLToPath(new URL("../../node_modules/pyodide/", import.meta.url)) });
    pyodide.FS.writeFile("/home/pyodide/graph.py", readFileSync(new URL("../../sandbox/runtimes/graph.py", import.meta.url), "utf8"));
  });

  async function runPython(source: string, doc: GraphDoc): Promise<string[]> {
    const lines: string[] = [];
    let read = false;
    pyodide.setStdout({ batched: (line: string) => void lines.push(line) });
    pyodide.setStdin({ stdin: () => (read ? null : ((read = true), serializeGraph(doc))) });
    // a fresh module namespace per run, like a fresh worker, then traverse() on the graph
    const globals = pyodide.globals.get("dict")();
    await pyodide.runPythonAsync(source, { globals, filename: "main.py" });
    if (globals.has("traverse")) await pyodide.runPythonAsync("import graph\ngraph._call_traverse(traverse)", { globals });
    return lines;
  }

  for (const algorithm of ["dfs", "bfs", "kruskal", "prim", "dijkstra"] as const) {
    for (const [name, doc] of Object.entries(PARITY_GRAPHS[algorithm])) {
      test(`${algorithm} written in Python animates exactly like the built-in (${name} graph)`, async () => {
        const parsed = parseOutput(await runPython(REFERENCE_PROGRAMS.python[algorithm], doc), doc);
        expect(parsed.error).toBeNull();
        const { actual, expected } = compareWithBuiltIn(doc, algorithm, parsed);
        expect(actual).toEqual(expected);
      });
    }
  }

  test("a program that visits vertices in any order animates as written", async () => {
    const parsed = parseOutput(await runPython("import random\nfrom graph import visit\n\ndef traverse(graph, start):\n    for v in random.sample(range(graph.n), graph.n):\n        visit(v)\n", SQUARE), SQUARE);
    expect(parsed.error).toBeNull();
    expect(parsed.steps.map((step) => step.kind)).toEqual(Array(6).fill("visit"));
    expect(new Set(parsed.steps.map((step) => step.node)).size).toBe(6);
  });

  test("a step along an edge that doesn't exist stops the run there", async () => {
    const parsed = parseOutput(await runPython("from graph import discover\n\ndef traverse(graph, start):\n    discover(0)\n    discover(5, 0)\n", SQUARE), SQUARE);
    expect(parsed.steps).toHaveLength(1);
    expect(parsed.error).toContain("there's no edge A–F");
  });

  test("graph.py writes infinity as null and escapes log text", async () => {
    const lines = await runPython(
      'import math\nfrom graph import set_distance, log\nset_distance(1, math.inf, 0)\nlog("a \\"quote\\"\\nand ü")',
      SQUARE,
    );
    expect(lines).toEqual(['@@ {"e":"dist","v":1,"d":null,"from":0}', '@@ {"e":"log","text":"a \\"quote\\"\\nand \\u00fc"}']);
  });
});

test.describe("the sandbox site", () => {
  test("firebase.json gives the deployed sandbox the same headers as the dev server", () => {
    const config = JSON.parse(readFileSync(new URL("../../firebase.json", import.meta.url), "utf8"));
    const site = config.hosting.find((h: { target: string }) => h.target === "sandbox");
    const all = site.headers.find((h: { source: string }) => h.source === "**").headers;
    const deployed = Object.fromEntries(all.map((h: { key: string; value: string }) => [h.key, h.value]));
    expect(deployed).toEqual(sandboxHeaders("production"));
    expect(deployed["Content-Security-Policy"]).not.toMatch(/report-(uri|to)/);
  });

  test("the pinned Pyodide is the installed one", () => {
    const installed = JSON.parse(readFileSync(new URL("../../node_modules/pyodide/package.json", import.meta.url), "utf8")).version;
    expect(installed).toBe(PYODIDE_VERSION);
  });
});
