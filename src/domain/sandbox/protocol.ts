import * as z from "zod";
import { compareLabels } from "../graph/ops";
import type { GraphDoc, GraphEdge, GraphNode } from "../graph/schema";
import { edgeWeight, type Step, type Traversal } from "../graph/traversal";

// The program reads the graph from stdin and writes one event per line to stdout:
//   @@ {"e":"visit","v":3}
// Any other line is console output. Vertices are numbered 0..n-1 in label order,
// the same in every language, so events can refer to them by index.

export const EVENT_PREFIX = "@@ ";
export const MAX_STEPS = 20_000;
// a DFS of the densest allowed graph (100 vertices, every edge) traces in about 300 KB
export const MAX_OUTPUT_CHARS = 512_000;
export const MAX_LOG_LENGTH = 200;
export const MAX_CONSOLE_LINES = 1_000;
export const MAX_CONSOLE_LINE_LENGTH = 500;

export function vertexOrder(doc: GraphDoc): GraphNode[] {
  return [...doc.nodes].sort((first, second) => compareLabels(first.label, second.label));
}

type IndexedEdge = { edge: GraphEdge; source: number; target: number };

function indexedEdges(doc: GraphDoc, indexById: Map<string, number>): IndexedEdge[] {
  return doc.edges
    .map((edge) => ({ edge, source: indexById.get(edge.source)!, target: indexById.get(edge.target)! }))
    .sort((first, second) => first.source - second.source || first.target - second.target);
}

const indexByIdOf = (vertices: GraphNode[]) => new Map(vertices.map((vertex, index) => [vertex.id, index]));

// first line: n m directed weighted root (-1 for none), then n labels, then m lines "u v weight"
export function serializeGraph(doc: GraphDoc): string {
  const vertices = vertexOrder(doc);
  const indexById = indexByIdOf(vertices);
  const rootIndex = vertices.findIndex((vertex) => vertex.isRoot);
  const header = [vertices.length, doc.edges.length, doc.directed ? 1 : 0, doc.weighted ? 1 : 0, rootIndex].join(" ");
  const labels = vertices.map((vertex) => vertex.label.replace(/[\r\n]/g, " "));
  const edges = indexedEdges(doc, indexById).map(
    ({ edge, source, target }) => `${source} ${target} ${edgeWeight(doc, edge.weight)}`,
  );
  return [header, ...labels, ...edges].join("\n") + "\n";
}

const Vertex = z.number().int().nonnegative();
const EdgeEnds = { u: Vertex, v: Vertex };

const EventSchema = z.discriminatedUnion("e", [
  // d: the start's distance, for shortest paths
  z.object({ e: z.literal("discover"), v: Vertex, from: Vertex.nullable().optional(), d: z.number().nullable().optional() }),
  z.object({ e: z.literal("visit"), v: Vertex }),
  z.object({ e: z.literal("finish"), v: Vertex }),
  z.object({ e: z.literal("back"), ...EdgeEnds }),
  z.object({ e: z.literal("tree"), ...EdgeEnds }),
  z.object({ e: z.literal("reject"), ...EdgeEnds }),
  // a null distance means infinity, since JSON has no Infinity
  z.object({ e: z.literal("dist"), v: Vertex, d: z.number().nullable(), from: Vertex.nullable().optional() }),
  // relaxing u → v with candidate distance d: shorter or not, the parser works out from earlier steps
  z.object({ e: z.literal("relax"), u: Vertex, v: Vertex, d: z.number().nullable() }),
  z.object({ e: z.literal("log"), text: z.string() }),
]);

type Event = z.infer<typeof EventSchema>;
const EVENT_KINDS = new Set(["discover", "visit", "finish", "back", "tree", "reject", "dist", "relax", "log"]);

export type ParsedOutput = {
  steps: Step[];
  console: string[];
  // the first problem found; steps before it are kept
  error: string | null;
};

class EventError extends Error {}

function describeIssue(issue: z.core.$ZodIssue): string {
  const where = issue.path.length > 0 ? `"${issue.path.join(".")}" ` : "";
  return `${where}${issue.message.toLowerCase()}`;
}

// turns the program's stdout into steps for the player, checking every vertex and edge against doc
export function parseOutput(lines: readonly string[], doc: GraphDoc): ParsedOutput {
  const vertices = vertexOrder(doc);
  const indexById = indexByIdOf(vertices);
  const edgeByEnds = new Map<string, GraphEdge>();
  for (const { edge, source, target } of indexedEdges(doc, indexById)) {
    edgeByEnds.set(`${source}>${target}`, edge);
    if (!doc.directed) edgeByEnds.set(`${target}>${source}`, edge);
  }

  const steps: Step[] = [];
  const consoleLines: string[] = [];
  const distances = new Map<string, number>();
  // how each vertex was discovered, so finishing it can say where the search returns to
  const discoveredVia = new Map<string, { parent: string | null; edge: string | null }>();
  let clock = 0;
  let outputChars = 0;
  let consoleTruncated = false;

  const vertexId = (index: number) => {
    if (index >= vertices.length) {
      const range = vertices.length === 0 ? "the graph has no vertices" : `vertices are numbered 0 to ${vertices.length - 1}`;
      throw new EventError(`vertex ${index} doesn't exist: ${range}`);
    }
    return vertices[index].id;
  };
  const edgeBetween = (from: number, to: number) => {
    const edge = edgeByEnds.get(`${from}>${to}`);
    if (edge) return edge;
    const arrow = doc.directed ? "→" : "–";
    throw new EventError(`there's no edge ${vertices[from]?.label ?? from}${arrow}${vertices[to]?.label ?? to}`);
  };
  // custom runs show the order vertices are reached, not a queue: no frontier
  const common = (node: string) => ({ node, low: [], frontier: [] });

  function toStep(event: Event): Step | null {
    switch (event.e) {
      case "discover": {
        const node = vertexId(event.v);
        const parent = event.from ?? null;
        const edge = parent === null ? null : edgeBetween(parent, event.v).id;
        const step: Step = { ...common(node), kind: "discover", parent: parent === null ? null : vertexId(parent), edge, time: ++clock };
        discoveredVia.set(node, { parent: step.parent, edge });
        if (event.d === undefined) return step;
        const distance = event.d ?? Infinity;
        distances.set(node, distance);
        return { ...step, distance };
      }
      case "visit":
        return { ...common(vertexId(event.v)), kind: "visit" };
      case "finish": {
        const node = vertexId(event.v);
        const via = discoveredVia.get(node) ?? { parent: null, edge: null };
        return { ...common(node), kind: "finish", ...via, time: ++clock };
      }
      case "back":
        return { ...common(vertexId(event.u)), kind: "back-edge", ancestor: vertexId(event.v), edge: edgeBetween(event.u, event.v).id };
      case "tree":
      case "reject": {
        const edge = edgeBetween(event.u, event.v);
        return {
          ...common(vertexId(event.u)),
          kind: "mst-edge",
          other: vertexId(event.v),
          edge: edge.id,
          weight: edgeWeight(doc, edge.weight),
          accepted: event.e === "tree",
        };
      }
      case "dist": {
        const node = vertexId(event.v);
        const value = event.d ?? Infinity;
        const before = distances.get(node) ?? Infinity;
        distances.set(node, value);
        if (event.from === undefined || event.from === null) return { ...common(node), kind: "distance", value };
        const edge = edgeBetween(event.from, event.v);
        return {
          ...common(vertexId(event.from)),
          kind: "relax",
          other: node,
          edge: edge.id,
          weight: edgeWeight(doc, edge.weight),
          before,
          after: value,
          improved: true,
        };
      }
      case "relax": {
        const node = vertexId(event.v);
        const edge = edgeBetween(event.u, event.v);
        const before = distances.get(node) ?? Infinity;
        const after = event.d ?? Infinity;
        const improved = after < before;
        if (improved) distances.set(node, after);
        return { ...common(vertexId(event.u)), kind: "relax", other: node, edge: edge.id, weight: edgeWeight(doc, edge.weight), before, after, improved };
      }
      case "log":
        return { ...common(steps[steps.length - 1]?.node ?? ""), kind: "log", text: event.text.slice(0, MAX_LOG_LENGTH) };
    }
  }

  for (const [index, line] of lines.entries()) {
    const where = `Output line ${index + 1}`;
    outputChars += line.length + 1;
    if (outputChars > MAX_OUTPUT_CHARS) {
      return { steps, console: consoleLines, error: `Output stopped at ${MAX_OUTPUT_CHARS.toLocaleString("en-US")} characters.` };
    }
    if (!line.startsWith(EVENT_PREFIX)) {
      if (consoleLines.length < MAX_CONSOLE_LINES) consoleLines.push(line.slice(0, MAX_CONSOLE_LINE_LENGTH));
      else if (!consoleTruncated) {
        consoleTruncated = true;
        consoleLines.push(`… more output hidden after ${MAX_CONSOLE_LINES.toLocaleString("en-US")} lines`);
      }
      continue;
    }

    let data: unknown;
    try {
      data = JSON.parse(line.slice(EVENT_PREFIX.length));
    } catch {
      return { steps, console: consoleLines, error: `${where}: the event isn't valid JSON.` };
    }
    const kind = (data as { e?: unknown } | null)?.e;
    if (typeof kind !== "string" || !EVENT_KINDS.has(kind)) {
      return { steps, console: consoleLines, error: `${where}: unknown event ${JSON.stringify(kind ?? null)}.` };
    }
    const parsed = EventSchema.safeParse(data);
    if (!parsed.success) {
      return { steps, console: consoleLines, error: `${where}: ${kind} event has ${describeIssue(parsed.error.issues[0])}.` };
    }

    let step: Step | null;
    try {
      step = toStep(parsed.data);
    } catch (error) {
      if (error instanceof EventError) return { steps, console: consoleLines, error: `${where}: ${error.message}.` };
      throw error;
    }
    if (!step) continue;
    if (steps.length >= MAX_STEPS) {
      return { steps, console: consoleLines, error: `Stopped after ${MAX_STEPS.toLocaleString("en-US")} steps.` };
    }
    steps.push(step);
  }
  return { steps, console: consoleLines, error: null };
}

export const customTraversal = (steps: Step[]): Traversal => ({ algorithm: "custom", start: null, steps });
