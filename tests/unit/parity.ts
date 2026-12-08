import { addEdge, addNode, setRoot } from "../../src/domain/graph/ops";
import { emptyGraph, type GraphDoc } from "../../src/domain/graph/schema";
import { stateAt, traverse, type BuiltinAlgorithmId, type Step } from "../../src/domain/graph/traversal";
import { customTraversal, type ParsedOutput } from "../../src/domain/sandbox/protocol";

// "The template animates like the built-in": shared by the Python unit tests and the C++/Java
// judge tests, so every language is held to the same definition.

// n vertices named A, B, C… joined by "AB" pairs with the given weights, rooted at A
export function graph(n: number, pairs: string[], options: { directed?: boolean; weights?: number[] } = {}): GraphDoc {
  let doc: GraphDoc = { ...emptyGraph(), directed: options.directed ?? false };
  for (let i = 0; i < n; i++) doc = addNode(doc, { x: i, y: 0 });
  const id = (label: string) => doc.nodes.find((v) => v.label === label)!.id;
  for (const [a, b] of pairs) doc = addEdge(doc, id(a), id(b));
  if (options.weights) doc = { ...doc, weighted: true, edges: doc.edges.map((edge, index) => ({ ...edge, weight: options.weights![index] })) };
  return setRoot(doc, id("A"), true);
}

// a square with a tail, and a vertex on its own
export const SQUARE_WITH_TAIL = graph(6, ["AB", "AC", "BD", "CD", "DE"]);
export const DIRECTED = graph(5, ["AB", "BC", "CA", "CD", "ED"], { directed: true });
// weighted, with a tie and a longer path that's still shorter, so relaxations both improve and don't
export const WEIGHTED = graph(6, ["AB", "AC", "BC", "BD", "CD", "CE", "DE", "EF", "DF"], { weights: [4, 1, 2, 5, 8, 10, 2, 3, 6] });

// which graphs each algorithm is checked on (the spanning trees need undirected graphs)
export const PARITY_GRAPHS: Record<BuiltinAlgorithmId, Record<string, GraphDoc>> = {
  bfs: { undirected: SQUARE_WITH_TAIL, directed: DIRECTED },
  dfs: { undirected: SQUARE_WITH_TAIL, directed: DIRECTED },
  dijkstra: { weighted: WEIGHTED, directed: DIRECTED },
  prim: { weighted: WEIGHTED },
  kruskal: { weighted: WEIGHTED, disconnected: SQUARE_WITH_TAIL },
};

// what the viewer shows of each step (custom runs have no queue: they list the visit order instead,
// which comes from these same steps)
export function stepShapes(doc: GraphDoc, steps: Step[]) {
  const label = new Map([...doc.nodes.map((n) => [n.id, n.label] as const), ...doc.edges.map((e) => [e.id, `edge ${e.id}`] as const)]);
  const name = (id: string | null | undefined) => (id === null || id === undefined ? id : label.get(id));
  return steps
    .filter((step) => step.kind !== "log")
    .map((step) => ({
      kind: step.kind,
      node: name(step.node),
      other: "other" in step ? name(step.other) : undefined,
      edge: "edge" in step ? name(step.edge) : undefined,
      parent: "parent" in step ? name(step.parent) : undefined,
      time: "time" in step ? step.time : undefined,
      accepted: "accepted" in step ? step.accepted : undefined,
      improved: "improved" in step ? step.improved : undefined,
      before: "before" in step ? step.before : undefined,
      after: "after" in step ? step.after : undefined,
      weight: "weight" in step ? step.weight : undefined,
    }));
}

// the picture after the last step: vertex colors, highlighted and faded edges, distances
function finalPicture(state: ReturnType<typeof stateAt>) {
  const sorted = <T,>(values: Iterable<T>) => [...values].map(String).sort();
  return {
    status: sorted([...state.status].map(([id, status]) => `${id}:${status}`)),
    treeEdges: sorted(state.treeEdges),
    rejectedEdges: sorted(state.rejectedEdges),
    distance: sorted([...state.distance].map(([id, distance]) => `${id}:${distance}`)),
  };
}

// the custom run and the built-in, side by side, for one expect(...).toEqual(...)
export function compareWithBuiltIn(doc: GraphDoc, algorithm: BuiltinAlgorithmId, parsed: ParsedOutput) {
  const builtIn = traverse(doc, algorithm);
  const custom = customTraversal(parsed.steps);
  // BFS and DFS distances come from the built-in's own bookkeeping, not from steps
  const picture = (state: ReturnType<typeof stateAt>) => {
    const whole = finalPicture(state);
    return algorithm === "bfs" || algorithm === "dfs" ? { ...whole, distance: [] } : whole;
  };
  return {
    actual: { steps: stepShapes(doc, parsed.steps), picture: picture(stateAt(custom, custom.steps.length)) },
    expected: { steps: stepShapes(doc, builtIn.steps), picture: picture(stateAt(builtIn, builtIn.steps.length)) },
  };
}
