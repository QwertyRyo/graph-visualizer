package judge;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.StringTokenizer;

/**
 * The graph the judge gives your program (graph-visualizer's helper for Java).
 *
 * <pre>
 * import judge.Graph;
 * import judge.Trace;
 *
 * public class Main {
 *   // the judge reads the graph you drew and calls this (see Harness)
 *   static void traverse(Graph graph, int start) {
 *     Trace.visit(start);
 *     for (Graph.Edge edge : graph.neighbors(start)) Trace.discover(edge.to, start);
 *   }
 * }
 * </pre>
 *
 * Vertices are numbered 0 to n - 1 in label order; labels.get(v) is the label the app shows.
 */
public final class Graph {
  public static final class Edge {
    public final int from;
    public final int to;
    /** 1 when the graph is unweighted. */
    public final double weight;

    Edge(int from, int to, double weight) {
      this.from = from;
      this.to = to;
      this.weight = weight;
    }
  }

  public final int n;
  public final int m;
  public final boolean directed;
  public final boolean weighted;
  /** The vertex marked as root in the app, or -1 when there is none. */
  public final int root;
  public final List<String> labels;
  /** Every edge once, as drawn. */
  public final List<Edge> edges;
  private final List<List<Edge>> adjacency;

  private Graph(int n, int m, boolean directed, boolean weighted, int root, List<String> labels, List<Edge> edges) {
    this.n = n;
    this.m = m;
    this.directed = directed;
    this.weighted = weighted;
    this.root = root;
    this.labels = Collections.unmodifiableList(labels);
    this.edges = Collections.unmodifiableList(edges);
    List<List<Edge>> outgoing = new ArrayList<>();
    for (int vertex = 0; vertex < n; vertex++) outgoing.add(new ArrayList<>());
    for (Edge edge : edges) {
      outgoing.get(edge.from).add(edge);
      if (!directed) outgoing.get(edge.to).add(new Edge(edge.to, edge.from, edge.weight));
    }
    for (List<Edge> list : outgoing) list.sort(Comparator.comparingInt(edge -> edge.to));
    List<List<Edge>> frozen = new ArrayList<>();
    for (List<Edge> list : outgoing) frozen.add(Collections.unmodifiableList(list));
    this.adjacency = Collections.unmodifiableList(frozen);
  }

  /** Edges leaving the vertex, ordered by target; an undirected edge appears at both ends. */
  public List<Edge> neighbors(int vertex) {
    return adjacency.get(vertex);
  }

  /**
   * Reads the graph the judge sends on standard input: "n m directed weighted root", then n labels,
   * then m lines "from to weight".
   */
  public static Graph read() throws IOException {
    BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    StringTokenizer header = new StringTokenizer(reader.readLine());
    int n = Integer.parseInt(header.nextToken());
    int m = Integer.parseInt(header.nextToken());
    boolean directed = !header.nextToken().equals("0");
    boolean weighted = !header.nextToken().equals("0");
    int root = Integer.parseInt(header.nextToken());
    List<String> labels = new ArrayList<>();
    for (int vertex = 0; vertex < n; vertex++) labels.add(reader.readLine());
    List<Edge> edges = new ArrayList<>();
    for (int edgeIndex = 0; edgeIndex < m; edgeIndex++) {
      StringTokenizer line = new StringTokenizer(reader.readLine());
      int from = Integer.parseInt(line.nextToken());
      int to = Integer.parseInt(line.nextToken());
      double weight = Double.parseDouble(line.nextToken());
      edges.add(new Edge(from, to, weight));
    }
    return new Graph(n, m, directed, weighted, root, labels, edges);
  }
}
