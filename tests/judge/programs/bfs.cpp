// Breadth-first search from the root, then from each vertex not reached yet:
// the same steps as the app's built-in BFS.
#include <queue>
#include <vector>

#include "graph.h"
using namespace judge;

int main() {
  Graph graph = read_graph();
  std::vector<bool> discovered(graph.n, false);
  std::vector<int> starts;
  if (graph.root >= 0) starts.push_back(graph.root);
  for (int vertex = 0; vertex < graph.n; ++vertex) starts.push_back(vertex);

  for (int start : starts) {
    if (discovered[start]) continue;
    std::queue<int> queue;
    discovered[start] = true;
    queue.push(start);
    trace::discover(start);
    trace::set_frontier(queue);
    while (!queue.empty()) {
      int vertex = queue.front();
      queue.pop();
      trace::visit(vertex);
      trace::set_frontier(queue);
      for (const Edge& edge : graph.neighbors(vertex)) {
        if (discovered[edge.to]) continue;
        discovered[edge.to] = true;
        queue.push(edge.to);
        trace::discover(edge.to, vertex);
        trace::set_frontier(queue);
      }
    }
  }
}
