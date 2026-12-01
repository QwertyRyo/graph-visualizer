// The judge's own main for C++, linked with the user's main.cpp: reads the graph the user drew and
// calls their traverse(graph, start), like the app's built-in algorithms run on it.
#include "graph.h"

void traverse(const judge::Graph& graph, int start);

int main() {
  const judge::Graph graph = judge::read_graph();
  // the root the user marked, else the first vertex by label (-1 for an empty graph)
  const int start = graph.root >= 0 ? graph.root : (graph.n > 0 ? 0 : -1);
  traverse(graph, start);
  return 0;
}
