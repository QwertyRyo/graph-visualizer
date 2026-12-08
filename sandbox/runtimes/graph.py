"""graph: the graph-visualizer helper for Python.

Write traverse(graph, start); the sandbox reads the graph you drew and calls it. Call the trace
functions so the app can animate what your algorithm does:

    from graph import visit, discover

    def traverse(graph, start):
        visit(start)
        for edge in graph.neighbors(start):
            discover(edge.to, start)

Vertices are numbered 0 to n - 1 in label order; graph.labels[v] is the label the app shows.
Each trace call prints one line like  @@ {"e":"visit","v":3}  and anything else you print
appears in the app's console.
"""

import json
import math
import sys

__all__ = [
    "Edge", "Graph", "read_graph",
    "discover", "visit", "finish", "tree_edge", "reject_edge", "back_edge",
    "set_distance", "relax", "log",
]


class Edge:
    __slots__ = ("from_", "to", "weight")

    def __init__(self, from_, to, weight):
        self.from_ = from_
        self.to = to
        # 1 when the graph is unweighted
        self.weight = weight

    def __repr__(self):
        return f"Edge({self.from_} -> {self.to}, weight={self.weight})"


class Graph:
    def __init__(self, n, directed, weighted, root, labels, edges):
        self.n = n
        self.m = len(edges)
        self.directed = directed
        self.weighted = weighted
        # the vertex marked as root in the app, or -1 when there is none
        self.root = root
        self.labels = labels
        # every edge once, as drawn
        self.edges = edges
        self._adjacency = [[] for _ in range(n)]
        for edge in edges:
            self._adjacency[edge.from_].append(edge)
            if not directed:
                self._adjacency[edge.to].append(Edge(edge.to, edge.from_, edge.weight))
        for outgoing in self._adjacency:
            outgoing.sort(key=lambda edge: edge.to)

    def neighbors(self, vertex):
        """Edges leaving the vertex, ordered by target; an undirected edge appears at both ends."""
        return self._adjacency[vertex]


def _number(text):
    value = float(text)
    return int(value) if value.is_integer() else value


def read_graph(stream=None):
    """Reads the graph from standard input: "n m directed weighted root", then n labels,
    then m lines "from to weight"."""
    lines = (stream or sys.stdin).read().split("\n")
    n, m, directed, weighted, root = (int(part) for part in lines[0].split())
    labels = lines[1 : 1 + n]
    edges = []
    for line in lines[1 + n : 1 + n + m]:
        from_, to, weight = line.split()
        edges.append(Edge(int(from_), int(to), _number(weight)))
    return Graph(n, directed != 0, weighted != 0, root, labels, edges)


def _call_traverse(traverse):
    """What the sandbox runs after your code: your traverse() on the graph you drew."""
    graph = read_graph()
    # the root you marked, else the first vertex by label (-1 for an empty graph)
    start = graph.root if graph.root >= 0 else (0 if graph.n > 0 else -1)
    return traverse(graph, start)


def _emit(**body):
    # one event per line, flushed so the events before a crash or a timeout still arrive
    print("@@ " + json.dumps(body, separators=(",", ":"), allow_nan=False), flush=True)




def _distance(value):
    # JSON has no infinity: null means "unreachable"
    if value is None or (isinstance(value, float) and (math.isinf(value) or math.isnan(value))):
        return None
    return value


def discover(vertex, from_=None, distance=None):
    """The vertex is seen for the first time, reached from from_ (None for a start vertex).
    Give a distance for the start of a shortest-path search (0)."""
    body = {"e": "discover", "v": int(vertex)}
    if from_ is not None:
        body["from"] = int(from_)
    if distance is not None:
        body["d"] = _distance(distance)
    _emit(**body)


def visit(vertex):
    """The vertex is being processed."""
    _emit(e="visit", v=int(vertex))


def finish(vertex):
    """Everything reachable from the vertex is done (depth-first search)."""
    _emit(e="finish", v=int(vertex))


def tree_edge(from_, to):
    """The edge from_ -> to joins the tree (spanning trees, search trees)."""
    _emit(e="tree", u=int(from_), v=int(to))


def reject_edge(from_, to):
    """The edge from_ -> to was considered and left out."""
    _emit(e="reject", u=int(from_), v=int(to))


def back_edge(from_, to):
    """The edge from_ -> to leads back to an ancestor (a cycle)."""
    _emit(e="back", u=int(from_), v=int(to))


def set_distance(vertex, distance, from_=None):
    """The vertex's best known distance, through the edge from_ -> vertex when given;
    pass math.inf for "unreachable"."""
    if from_ is None:
        _emit(e="dist", v=int(vertex), d=_distance(distance))
    else:
        _emit(e="dist", v=int(vertex), d=_distance(distance), **{"from": int(from_)})


def relax(from_, to, distance):
    """Tries the edge from_ -> to: distance is the length of the path through it. The app shows
    whether that's shorter than to's best so far, and keeps the shorter one."""
    _emit(e="relax", u=int(from_), v=int(to), d=_distance(distance))








def log(text):
    """A note shown next to the current step (up to 200 characters)."""
    _emit(e="log", text=str(text))
