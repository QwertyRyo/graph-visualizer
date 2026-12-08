import { traverseOpening, type CodeLanguage } from "../../src/editor/sandbox/languages.ts";

// The built-in algorithms rewritten as sandbox programs in each language, on the locked frame.
// The app offers no templates; these prove a program can animate exactly like each built-in
// (tests/unit/sandbox.spec.ts for Python, tests/judge/escape.spec.ts for C++ and Java).

export const REFERENCE_ALGORITHMS = ["dfs", "bfs", "kruskal", "prim", "dijkstra"] as const;
export type ReferenceAlgorithm = (typeof REFERENCE_ALGORITHMS)[number];

const PYTHON_BFS = `# Breadth-first search from start, then from each vertex not reached yet.
# The sandbox calls traverse() with the graph you drew; start is its root.
# Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
from collections import deque
from graph import discover, visit


${traverseOpening("python")}
    for root in [start] + list(range(graph.n)):
        if root < 0 or discovered[root]:
            continue
        queue = deque([root])
        discovered[root] = True
        discover(root)
        while queue:
            vertex = queue.popleft()
            finished[vertex] = True
            visit(vertex)
            for edge in graph.neighbors(vertex):
                if discovered[edge.to]:
                    continue
                discovered[edge.to] = True
                queue.append(edge.to)
                discover(edge.to, vertex)
`;

const PYTHON_DFS = `# Depth-first search from start, then from each vertex not reached yet.
# The sandbox calls traverse() with the graph you drew; start is its root.
# Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
from graph import discover, finish, back_edge


${traverseOpening("python")}

    def explore(vertex, parent):
        discovered[vertex] = True
        discover(vertex, parent)
        skipped_parent = False
        for edge in graph.neighbors(vertex):
            if not discovered[edge.to]:
                explore(edge.to, vertex)
            elif not finished[edge.to]:
                # in an undirected graph, the edge we came in by isn't a cycle
                if not graph.directed and edge.to == parent and not skipped_parent:
                    skipped_parent = True
                    continue
                back_edge(vertex, edge.to)
        finished[vertex] = True
        finish(vertex)

    for root in [start] + list(range(graph.n)):
        if root >= 0 and not discovered[root]:
            explore(root, None)
`;

const PYTHON_DIJKSTRA = `# Dijkstra's algorithm from start: shortest paths, when every edge weight is 0 or more.
# The sandbox calls traverse() with the graph you drew; start is its root.
# Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
import math
from graph import discover, visit, relax


${traverseOpening("python")}
    if start < 0:
        return
    # here, discovered: reached, with a distance; finished: the distance is final
    distance = [math.inf] * graph.n  # the shortest path found so far
    distance[start] = 0
    discovered[start] = True
    discover(start, distance=0)
    while True:
        # the closest vertex reached but not final (ties by label)
        waiting = [v for v in range(graph.n) if discovered[v] and not finished[v]]
        if not waiting:
            break
        vertex = min(waiting, key=lambda v: (distance[v], v))
        finished[vertex] = True
        visit(vertex)
        for edge in graph.neighbors(vertex):
            if finished[edge.to]:
                continue
            through = distance[vertex] + edge.weight
            if through < distance[edge.to]:
                distance[edge.to] = through
                discovered[edge.to] = True
            relax(vertex, edge.to, through)
`;

const PYTHON_PRIM = `# Prim's algorithm from start: a minimum spanning tree of an undirected graph.
# The sandbox calls traverse() with the graph you drew; start is its root.
# Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
from graph import discover, tree_edge, reject_edge


${traverseOpening("python")}
    if start < 0:
        return
    # here, finished: in the tree; discovered: in the tree, or at the end of a candidate edge
    candidates = []  # edges leaving the tree, cheapest first
    tree_size = 0

    def grow(vertex):
        nonlocal tree_size
        discovered[vertex] = finished[vertex] = True
        tree_size += 1
        for edge in graph.edges:
            if (edge.from_ == vertex and not finished[edge.to]) or (edge.to == vertex and not finished[edge.from_]):
                candidates.append(edge)
                discovered[edge.to if edge.from_ == vertex else edge.from_] = True
        candidates.sort(key=lambda edge: (edge.weight, edge.from_, edge.to))

    grow(start)
    discover(start)
    while candidates and tree_size < graph.n:
        edge = candidates.pop(0)
        near, far = (edge.from_, edge.to) if finished[edge.from_] else (edge.to, edge.from_)
        if finished[far]:
            reject_edge(near, far)  # both ends are in the tree already: it would make a cycle
        else:
            grow(far)
            tree_edge(near, far)
`;

const PYTHON_KRUSKAL = `# Kruskal's algorithm: a minimum spanning tree (a forest, if the graph is disconnected).
# The sandbox calls traverse() with the graph you drew; Kruskal's algorithm doesn't need start.
# Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
from graph import tree_edge, reject_edge


${traverseOpening("python")}
    # here, discovered: an edge to v has been checked; finished: v is in the tree
    edges = sorted(graph.edges, key=lambda edge: (edge.weight, edge.from_, edge.to))
    parent = list(range(graph.n))  # union-find: each vertex points toward its tree's root

    def find(vertex):
        while parent[vertex] != vertex:
            parent[vertex] = parent[parent[vertex]]
            vertex = parent[vertex]
        return vertex

    kept = 0
    for edge in edges:
        if kept >= graph.n - 1:
            break
        discovered[edge.from_] = discovered[edge.to] = True
        a, b = find(edge.from_), find(edge.to)
        if a != b:
            parent[a] = b  # joins two separate trees
            kept += 1
            finished[edge.from_] = finished[edge.to] = True
            tree_edge(edge.from_, edge.to)
        else:
            reject_edge(edge.from_, edge.to)  # already connected: it would make a cycle
`;

const CPP_BFS = `// Breadth-first search from start, then from each vertex not reached yet.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
#include <queue>
#include <vector>

#include "graph.h"
using namespace judge;

${traverseOpening("cpp")}
  std::vector<int> roots{start};
  for (int vertex = 0; vertex < graph.n; ++vertex) roots.push_back(vertex);

  for (int root : roots) {
    if (root < 0 || discovered[root]) continue;
    std::queue<int> queue;
    discovered[root] = true;
    queue.push(root);
    trace::discover(root);
    while (!queue.empty()) {
      int vertex = queue.front();
      queue.pop();
      finished[vertex] = true;
      trace::visit(vertex);
      for (const Edge& edge : graph.neighbors(vertex)) {
        if (discovered[edge.to]) continue;
        discovered[edge.to] = true;
        queue.push(edge.to);
        trace::discover(edge.to, vertex);
      }
    }
  }
}
`;

const CPP_DFS = `// Depth-first search from start, then from each vertex not reached yet.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
#include <functional>
#include <vector>

#include "graph.h"
using namespace judge;

${traverseOpening("cpp")}
  std::function<void(int, int)> explore = [&](int vertex, int parent) {
    discovered[vertex] = true;
    trace::discover(vertex, parent);
    bool skipped_parent = false;
    for (const Edge& edge : graph.neighbors(vertex)) {
      if (!discovered[edge.to]) {
        explore(edge.to, vertex);
      } else if (!finished[edge.to]) {
        // in an undirected graph, the edge we came in by isn't a cycle
        if (!graph.directed && edge.to == parent && !skipped_parent) {
          skipped_parent = true;
          continue;
        }
        trace::back_edge(vertex, edge.to);
      }
    }
    finished[vertex] = true;
    trace::finish(vertex);
  };

  std::vector<int> roots{start};
  for (int vertex = 0; vertex < graph.n; ++vertex) roots.push_back(vertex);
  for (int root : roots) {
    if (root >= 0 && !discovered[root]) explore(root, -1);
  }
}
`;

const CPP_DIJKSTRA = `// Dijkstra's algorithm from start: shortest paths, when every edge weight is 0 or more.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
#include <cmath>
#include <vector>

#include "graph.h"
using namespace judge;

${traverseOpening("cpp")}
  if (start < 0) return;
  // here, discovered: reached, with a distance; finished: the distance is final
  std::vector<double> distance(graph.n, INFINITY);  // the shortest path found so far
  distance[start] = 0;
  discovered[start] = true;
  trace::discover(start, -1, 0);
  for (;;) {
    // the closest vertex reached but not final (ties by label)
    int vertex = -1;
    for (int v = 0; v < graph.n; ++v) {
      if (discovered[v] && !finished[v] && (vertex < 0 || distance[v] < distance[vertex])) vertex = v;
    }
    if (vertex < 0) break;
    finished[vertex] = true;
    trace::visit(vertex);
    for (const Edge& edge : graph.neighbors(vertex)) {
      if (finished[edge.to]) continue;
      double through = distance[vertex] + edge.weight;
      if (through < distance[edge.to]) {
        distance[edge.to] = through;
        discovered[edge.to] = true;
      }
      trace::relax(vertex, edge.to, through);
    }
  }
}
`;

const CPP_PRIM = `// Prim's algorithm from start: a minimum spanning tree of an undirected graph.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
#include <algorithm>
#include <tuple>
#include <vector>

#include "graph.h"
using namespace judge;

${traverseOpening("cpp")}
  if (start < 0) return;
  // here, finished: in the tree; discovered: in the tree, or at the end of a candidate edge
  std::vector<Edge> candidates;  // edges leaving the tree, cheapest first
  int tree_size = 0;
  auto cheaper = [](const Edge& a, const Edge& b) { return std::tie(a.weight, a.from, a.to) < std::tie(b.weight, b.from, b.to); };

  auto grow = [&](int vertex) {
    discovered[vertex] = finished[vertex] = true;
    ++tree_size;
    for (const Edge& edge : graph.edges) {
      bool leaves = (edge.from == vertex && !finished[edge.to]) || (edge.to == vertex && !finished[edge.from]);
      if (!leaves) continue;
      candidates.push_back(edge);
      discovered[edge.from == vertex ? edge.to : edge.from] = true;
    }
    std::stable_sort(candidates.begin(), candidates.end(), cheaper);
  };

  grow(start);
  trace::discover(start);
  while (!candidates.empty() && tree_size < graph.n) {
    Edge edge = candidates.front();
    candidates.erase(candidates.begin());
    int near = finished[edge.from] ? edge.from : edge.to;
    int far = near == edge.from ? edge.to : edge.from;
    if (finished[far]) {
      trace::reject_edge(near, far);  // both ends are in the tree already: it would make a cycle
    } else {
      grow(far);
      trace::tree_edge(near, far);
    }
  }
}
`;

const CPP_KRUSKAL = `// Kruskal's algorithm: a minimum spanning tree (a forest, if the graph is disconnected).
// The judge calls traverse() with the graph you drew; Kruskal's algorithm doesn't need start.
// Vertices are 0 to graph.n - 1 in label order; graph.labels[v] is the label.
#include <algorithm>
#include <numeric>
#include <tuple>
#include <vector>

#include "graph.h"
using namespace judge;

${traverseOpening("cpp")}
  (void)start;
  // here, discovered: an edge to v has been checked; finished: v is in the tree
  std::vector<Edge> edges = graph.edges;
  std::stable_sort(edges.begin(), edges.end(), [](const Edge& a, const Edge& b) {
    return std::tie(a.weight, a.from, a.to) < std::tie(b.weight, b.from, b.to);
  });
  // union-find: each vertex points toward its tree's root
  std::vector<int> parent(graph.n);
  std::iota(parent.begin(), parent.end(), 0);
  auto find = [&](int vertex) {
    while (parent[vertex] != vertex) vertex = parent[vertex] = parent[parent[vertex]];
    return vertex;
  };

  int kept = 0;
  for (const Edge& edge : edges) {
    if (kept >= graph.n - 1) break;
    discovered[edge.from] = discovered[edge.to] = true;
    int a = find(edge.from), b = find(edge.to);
    if (a != b) {
      parent[a] = b;  // joins two separate trees
      ++kept;
      finished[edge.from] = finished[edge.to] = true;
      trace::tree_edge(edge.from, edge.to);
    } else {
      trace::reject_edge(edge.from, edge.to);  // already connected: it would make a cycle
    }
  }
}
`;

const JAVA_BFS = `// Breadth-first search from start, then from each vertex not reached yet.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels.get(v) is the label.
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

import judge.Graph;
import judge.Trace;

public class Main {
${traverseOpening("java")}
    List<Integer> roots = new ArrayList<>(List.of(start));
    for (int vertex = 0; vertex < graph.n; vertex++) roots.add(vertex);

    for (int root : roots) {
      if (root < 0 || discovered[root]) continue;
      ArrayDeque<Integer> queue = new ArrayDeque<>();
      discovered[root] = true;
      queue.add(root);
      Trace.discover(root);
      while (!queue.isEmpty()) {
        int vertex = queue.poll();
        finished[vertex] = true;
        Trace.visit(vertex);
        for (Graph.Edge edge : graph.neighbors(vertex)) {
          if (discovered[edge.to]) continue;
          discovered[edge.to] = true;
          queue.add(edge.to);
          Trace.discover(edge.to, vertex);
        }
      }
    }
  }
}
`;

const JAVA_DFS = `// Depth-first search from start, then from each vertex not reached yet.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels.get(v) is the label.
import judge.Graph;
import judge.Trace;

public class Main {
  static void explore(Graph graph, boolean[] discovered, boolean[] finished, int vertex, int parent) {
    discovered[vertex] = true;
    if (parent < 0) Trace.discover(vertex);
    else Trace.discover(vertex, parent);
    boolean skippedParent = false;
    for (Graph.Edge edge : graph.neighbors(vertex)) {
      if (!discovered[edge.to]) {
        explore(graph, discovered, finished, edge.to, vertex);
      } else if (!finished[edge.to]) {
        // in an undirected graph, the edge we came in by isn't a cycle
        if (!graph.directed && edge.to == parent && !skippedParent) {
          skippedParent = true;
          continue;
        }
        Trace.backEdge(vertex, edge.to);
      }
    }
    finished[vertex] = true;
    Trace.finish(vertex);
  }

${traverseOpening("java")}
    if (start >= 0) explore(graph, discovered, finished, start, -1);
    for (int vertex = 0; vertex < graph.n; vertex++) {
      if (!discovered[vertex]) explore(graph, discovered, finished, vertex, -1);
    }
  }
}
`;

const JAVA_DIJKSTRA = `// Dijkstra's algorithm from start: shortest paths, when every edge weight is 0 or more.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels.get(v) is the label.
import java.util.Arrays;

import judge.Graph;
import judge.Trace;

public class Main {
${traverseOpening("java")}
    if (start < 0) return;
    // here, discovered: reached, with a distance; finished: the distance is final
    double[] distance = new double[graph.n]; // the shortest path found so far
    Arrays.fill(distance, Double.POSITIVE_INFINITY);
    distance[start] = 0;
    discovered[start] = true;
    Trace.discover(start, -1, 0);
    for (;;) {
      // the closest vertex reached but not final (ties by label)
      int vertex = -1;
      for (int v = 0; v < graph.n; v++) {
        if (discovered[v] && !finished[v] && (vertex < 0 || distance[v] < distance[vertex])) vertex = v;
      }
      if (vertex < 0) break;
      finished[vertex] = true;
      Trace.visit(vertex);
      for (Graph.Edge edge : graph.neighbors(vertex)) {
        if (finished[edge.to]) continue;
        double through = distance[vertex] + edge.weight;
        if (through < distance[edge.to]) {
          distance[edge.to] = through;
          discovered[edge.to] = true;
        }
        Trace.relax(vertex, edge.to, through);
      }
    }
  }
}
`;

const JAVA_PRIM = `// Prim's algorithm from start: a minimum spanning tree of an undirected graph.
// The judge calls traverse() with the graph you drew; start is its root.
// Vertices are 0 to graph.n - 1 in label order; graph.labels.get(v) is the label.
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import judge.Graph;
import judge.Trace;

public class Main {
  static final Comparator<Graph.Edge> CHEAPEST =
      Comparator.<Graph.Edge>comparingDouble(edge -> edge.weight).thenComparingInt(edge -> edge.from).thenComparingInt(edge -> edge.to);

  // adds vertex to the tree, and the edges leaving it to the candidates
  static void grow(Graph graph, boolean[] discovered, boolean[] finished, List<Graph.Edge> candidates, int vertex) {
    discovered[vertex] = finished[vertex] = true;
    for (Graph.Edge edge : graph.edges) {
      boolean leaves = (edge.from == vertex && !finished[edge.to]) || (edge.to == vertex && !finished[edge.from]);
      if (!leaves) continue;
      candidates.add(edge);
      discovered[edge.from == vertex ? edge.to : edge.from] = true;
    }
    candidates.sort(CHEAPEST); // stable: equal edges keep their order
  }

${traverseOpening("java")}
    if (start < 0) return;
    // here, finished: in the tree; discovered: in the tree, or at the end of a candidate edge
    List<Graph.Edge> candidates = new ArrayList<>(); // edges leaving the tree, cheapest first
    grow(graph, discovered, finished, candidates, start);
    int treeSize = 1;
    Trace.discover(start);
    while (!candidates.isEmpty() && treeSize < graph.n) {
      Graph.Edge edge = candidates.remove(0);
      int near = finished[edge.from] ? edge.from : edge.to;
      int far = near == edge.from ? edge.to : edge.from;
      if (finished[far]) {
        Trace.rejectEdge(near, far); // both ends are in the tree already: it would make a cycle
      } else {
        grow(graph, discovered, finished, candidates, far);
        treeSize++;
        Trace.treeEdge(near, far);
      }
    }
  }
}
`;

const JAVA_KRUSKAL = `// Kruskal's algorithm: a minimum spanning tree (a forest, if the graph is disconnected).
// The judge calls traverse() with the graph you drew; Kruskal's algorithm doesn't need start.
// Vertices are 0 to graph.n - 1 in label order; graph.labels.get(v) is the label.
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import judge.Graph;
import judge.Trace;

public class Main {
  // union-find: each vertex points toward its tree's root
  static int find(int[] parent, int vertex) {
    while (parent[vertex] != vertex) vertex = parent[vertex] = parent[parent[vertex]];
    return vertex;
  }

${traverseOpening("java")}
    // here, discovered: an edge to v has been checked; finished: v is in the tree
    List<Graph.Edge> edges = new ArrayList<>(graph.edges);
    edges.sort(Comparator.<Graph.Edge>comparingDouble(edge -> edge.weight).thenComparingInt(edge -> edge.from).thenComparingInt(edge -> edge.to));
    int[] parent = new int[graph.n];
    for (int vertex = 0; vertex < graph.n; vertex++) parent[vertex] = vertex;

    int kept = 0;
    for (Graph.Edge edge : edges) {
      if (kept >= graph.n - 1) break;
      discovered[edge.from] = discovered[edge.to] = true;
      int a = find(parent, edge.from), b = find(parent, edge.to);
      if (a != b) {
        parent[a] = b; // joins two separate trees
        kept++;
        finished[edge.from] = finished[edge.to] = true;
        Trace.treeEdge(edge.from, edge.to);
      } else {
        Trace.rejectEdge(edge.from, edge.to); // already connected: it would make a cycle
      }
    }
  }
}
`;

export const REFERENCE_PROGRAMS: Record<CodeLanguage, Record<ReferenceAlgorithm, string>> = {
  python: { bfs: PYTHON_BFS, dfs: PYTHON_DFS, kruskal: PYTHON_KRUSKAL, prim: PYTHON_PRIM, dijkstra: PYTHON_DIJKSTRA },
  cpp: { bfs: CPP_BFS, dfs: CPP_DFS, kruskal: CPP_KRUSKAL, prim: CPP_PRIM, dijkstra: CPP_DIJKSTRA },
  java: { bfs: JAVA_BFS, dfs: JAVA_DFS, kruskal: JAVA_KRUSKAL, prim: JAVA_PRIM, dijkstra: JAVA_DIJKSTRA },
};
