// The code panel's languages. Like the built-in algorithms, a program is a function the sandbox
// calls on the graph the user drew: traverse(graph, start), where start is the root (or the
// first vertex by label). Each language starts from the same locked frame and an empty body.

export const CODE_LANGUAGES = ["python", "cpp", "java"] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

export const LANGUAGE_LABELS: Record<CodeLanguage, string> = { python: "Python", cpp: "C++", java: "Java" };

// what each language's function looks like, for the panel's hint
export const SIGNATURES: Record<CodeLanguage, string> = {
  python: "def traverse(graph, start)",
  cpp: "void traverse(const Graph& graph, int start)",
  java: "static void traverse(Graph graph, int start)",
};

// The lines the editor locks (functionFrame.ts) in every program: a description of the graph
// traverse() receives, the function's header, the discovered and finished arrays with comments on
// what they're for, and the closing braces.
// Each group of header lines stays together; code may go between groups (Java's fields and
// helpers) and after the last one (the function's body).
export type Frame = { header: readonly (readonly string[])[]; footer: readonly string[] };

export const FRAMES: Record<CodeLanguage, Frame> = {
  python: {
    header: [
      [
        "# graph: the graph you drew.",
        "#   graph.n             number of vertices, numbered 0 to n - 1 in label order",
        "#   graph.m             number of edges",
        "#   graph.directed      True if the edges have a direction",
        "#   graph.weighted      True if the edges have weights (if not, every weight is 1)",
        "#   graph.root          the vertex marked as root, or -1 if there's none",
        "#   graph.labels[v]     the label shown on vertex v",
        "#   graph.edges         every edge once, as drawn",
        "#   graph.neighbors(v)  the edges leaving v, ordered by target vertex; an",
        "#                       undirected edge is listed at both of its ends",
        "# An edge has edge.from_, edge.to and edge.weight.",
        "# start: the root, or vertex 0 if there's no root (-1 if the graph is empty).",
        "def traverse(graph, start):",
        "    # discovered[v] is True once v has been reached. Setting it only keeps track:",
        "    # call discover(v, parent) to give v its orange marker on the canvas.",
        "    discovered = [False] * graph.n",
        "    # finished[v] is True once v is fully processed. Call finish(v), or visit(v),",
        "    # to turn its marker dark on the canvas.",
        "    finished = [False] * graph.n",
      ],
    ],
    footer: [],
  },
  cpp: {
    header: [
      [
        "// graph: the graph you drew (a judge::Graph).",
        "//   graph.n             number of vertices, numbered 0 to n - 1 in label order",
        "//   graph.m             number of edges",
        "//   graph.directed      true if the edges have a direction",
        "//   graph.weighted      true if the edges have weights (if not, every weight is 1)",
        "//   graph.root          the vertex marked as root, or -1 if there's none",
        "//   graph.labels[v]     the label shown on vertex v (a std::string)",
        "//   graph.edges         every edge once, as drawn (a std::vector<Edge>)",
        "//   graph.neighbors(v)  the edges leaving v, ordered by target vertex; an",
        "//                       undirected edge is listed at both of its ends",
        "// An Edge has edge.from, edge.to and edge.weight (a double).",
        "// start: the root, or vertex 0 if there's no root (-1 if the graph is empty).",
        "void traverse(const Graph& graph, int start) {",
        "  // discovered[v] is true once v has been reached. Setting it only keeps track:",
        "  // call trace::discover(v, parent) to give v its orange marker on the canvas.",
        "  std::vector<bool> discovered(graph.n, false);",
        "  // finished[v] is true once v is fully processed. Call trace::finish(v), or",
        "  // trace::visit(v), to turn its marker dark on the canvas.",
        "  std::vector<bool> finished(graph.n, false);",
      ],
    ],
    footer: ["}"],
  },
  java: {
    header: [
      ["public class Main {"],
      [
        "  // graph: the graph you drew.",
        "  //   graph.n                number of vertices, numbered 0 to n - 1 in label order",
        "  //   graph.m                number of edges",
        "  //   graph.directed         true if the edges have a direction",
        "  //   graph.weighted         true if the edges have weights (if not, every weight is 1)",
        "  //   graph.root             the vertex marked as root, or -1 if there's none",
        "  //   graph.labels.get(v)    the label shown on vertex v",
        "  //   graph.edges            every edge once, as drawn (a List<Graph.Edge>)",
        "  //   graph.neighbors(v)     the edges leaving v, ordered by target vertex; an",
        "  //                          undirected edge is listed at both of its ends",
        "  // A Graph.Edge has edge.from, edge.to and edge.weight (a double).",
        "  // start: the root, or vertex 0 if there's no root (-1 if the graph is empty).",
        "  static void traverse(Graph graph, int start) {",
        "    // discovered[v] is true once v has been reached. Setting it only keeps track:",
        "    // call Trace.discover(v, parent) to give v its orange marker on the canvas.",
        "    boolean[] discovered = new boolean[graph.n];",
        "    // finished[v] is true once v is fully processed. Call Trace.finish(v), or",
        "    // Trace.visit(v), to turn its marker dark on the canvas.",
        "    boolean[] finished = new boolean[graph.n];",
      ],
    ],
    footer: ["  }", "}"],
  },
};

// the locked opening of traverse(): the graph's description, the header, the arrays and their comments
export const traverseOpening = (language: CodeLanguage) => FRAMES[language].header[FRAMES[language].header.length - 1].join("\n");

const PYTHON_TRACE_CALLS = "discover, visit, finish, back_edge, tree_edge, reject_edge, relax, set_distance, log";

// what a language starts with: the locked frame, the helper library, and an empty body to write
export const STARTER_CODE: Record<CodeLanguage, string> = {
  python: `# Write the body of traverse() below: the sandbox calls it with the graph you drew.
from graph import ${PYTHON_TRACE_CALLS}


${traverseOpening("python")}
`,
  cpp: `// Write the body of traverse() below: the judge calls it with the graph you drew.
#include "graph.h"
using namespace judge;

${traverseOpening("cpp")}
}
`,
  java: `// Write the body of traverse() below: the judge calls it with the graph you drew.
import judge.Graph;
import judge.Trace;

public class Main {
${traverseOpening("java")}
  }
}
`,
};
