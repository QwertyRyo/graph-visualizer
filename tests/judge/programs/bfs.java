// Breadth-first search from the root, then from each vertex not reached yet:
// the same steps as the app's built-in BFS.
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

import judge.Graph;
import judge.Trace;

public class Main {
  public static void main(String[] arguments) throws Exception {
    Graph graph = Graph.read();
    boolean[] discovered = new boolean[graph.n];
    List<Integer> starts = new ArrayList<>();
    if (graph.root >= 0) starts.add(graph.root);
    for (int vertex = 0; vertex < graph.n; vertex++) starts.add(vertex);

    for (int start : starts) {
      if (discovered[start]) continue;
      ArrayDeque<Integer> queue = new ArrayDeque<>();
      discovered[start] = true;
      queue.add(start);
      Trace.discover(start);
      Trace.setFrontier(queue);
      while (!queue.isEmpty()) {
        int vertex = queue.poll();
        Trace.visit(vertex);
        Trace.setFrontier(queue);
        for (Graph.Edge edge : graph.neighbors(vertex)) {
          if (discovered[edge.to]) continue;
          discovered[edge.to] = true;
          queue.add(edge.to);
          Trace.discover(edge.to, vertex);
          Trace.setFrontier(queue);
        }
      }
    }
  }
}
