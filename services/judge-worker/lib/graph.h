// graph.h: the graph-visualizer judge's helper for C++.
//
// Read the graph, run your algorithm, and call trace:: functions so the app can animate it:
//
//   #include "graph.h"
//   using namespace judge;
//
//   int main() {
//     Graph graph = read_graph();
//     trace::visit(graph.root);
//     for (const Edge& edge : graph.neighbors(graph.root)) trace::discover(edge.to, graph.root);
//   }
//
// Vertices are numbered 0 to n - 1 in label order; graph.labels[v] is the label the app shows.
// Each trace:: call prints one line like  @@ {"e":"visit","v":3}  and anything else you print
// appears in the app's console.
#pragma once

#include <algorithm>
#include <charconv>
#include <cmath>
#include <iostream>
#include <queue>
#include <stack>
#include <string>
#include <vector>

namespace judge {

struct Edge {
  int from;
  int to;
  // 1 when the graph is unweighted
  double weight;
};

struct Graph {
  int n = 0;
  int m = 0;
  bool directed = false;
  bool weighted = false;
  // the vertex marked as root in the app, or -1 when there is none
  int root = -1;
  std::vector<std::string> labels;
  // every edge once, as drawn
  std::vector<Edge> edges;
  // edges leaving each vertex, ordered by target; an undirected edge appears at both ends
  std::vector<std::vector<Edge>> adjacency;

  const std::vector<Edge>& neighbors(int vertex) const { return adjacency.at(vertex); }
};

// Reads the graph the judge sends on standard input:
// "n m directed weighted root", then n labels, then m lines "from to weight".
inline Graph read_graph(std::istream& input = std::cin) {
  Graph graph;
  int directed = 0;
  int weighted = 0;
  input >> graph.n >> graph.m >> directed >> weighted >> graph.root;
  graph.directed = directed != 0;
  graph.weighted = weighted != 0;
  std::string rest_of_header;
  std::getline(input, rest_of_header);
  graph.labels.resize(graph.n);
  for (std::string& label : graph.labels) std::getline(input, label);
  graph.adjacency.resize(graph.n);
  for (int edge_index = 0; edge_index < graph.m; ++edge_index) {
    Edge edge{};
    input >> edge.from >> edge.to >> edge.weight;
    graph.edges.push_back(edge);
    graph.adjacency[edge.from].push_back(edge);
    if (!graph.directed) graph.adjacency[edge.to].push_back(Edge{edge.to, edge.from, edge.weight});
  }
  for (std::vector<Edge>& outgoing : graph.adjacency) {
    std::sort(outgoing.begin(), outgoing.end(), [](const Edge& first, const Edge& second) { return first.to < second.to; });
  }
  return graph;
}

namespace trace {
namespace detail {

inline void append_number(std::string& out, double value) {
  // JSON has no infinity: null means "unreachable"
  if (std::isinf(value) || std::isnan(value)) {
    out += "null";
    return;
  }
  char buffer[64];
  auto [end, error] = std::to_chars(buffer, buffer + sizeof buffer, value);
  out.append(buffer, error == std::errc() ? end : buffer);
}

inline void append_string(std::string& out, const std::string& text) {
  static const char hex_digits[] = "0123456789abcdef";
  out += '"';
  for (unsigned char character : text) {
    switch (character) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (character < 0x20) {
          out += "\\u00";
          out += hex_digits[character >> 4];
          out += hex_digits[character & 0xf];
        } else {
          out += static_cast<char>(character);
        }
    }
  }
  out += '"';
}

inline void append_vertices(std::string& out, const std::vector<int>& vertices) {
  out += '[';
  for (std::size_t position = 0; position < vertices.size(); ++position) {
    if (position > 0) out += ',';
    out += std::to_string(vertices[position]);
  }
  out += ']';
}

// one event per line, flushed so the events before a crash or a timeout still arrive
inline void emit(const std::string& body) {
  std::cout << "@@ {" << body << "}\n" << std::flush;
}

inline std::string vertex_event(const char* kind, int vertex) {
  return std::string("\"e\":\"") + kind + "\",\"v\":" + std::to_string(vertex);
}

inline std::string edge_event(const char* kind, int from, int to) {
  return std::string("\"e\":\"") + kind + "\",\"u\":" + std::to_string(from) + ",\"v\":" + std::to_string(to);
}

}  // namespace detail

// vertex is seen for the first time, reached from `from` (-1 for a start vertex)
inline void discover(int vertex, int from = -1) {
  std::string body = detail::vertex_event("discover", vertex);
  if (from >= 0) body += ",\"from\":" + std::to_string(from);
  detail::emit(body);
}

// vertex is being processed
inline void visit(int vertex) { detail::emit(detail::vertex_event("visit", vertex)); }

// everything reachable from vertex is done (depth-first search)
inline void finish(int vertex) { detail::emit(detail::vertex_event("finish", vertex)); }

// the edge from → to joins the tree (spanning trees, search trees)
inline void tree_edge(int from, int to) { detail::emit(detail::edge_event("tree", from, to)); }

// the edge from → to was considered and left out
inline void reject_edge(int from, int to) { detail::emit(detail::edge_event("reject", from, to)); }

// the edge from → to leads back to an ancestor (a cycle)
inline void back_edge(int from, int to) { detail::emit(detail::edge_event("back", from, to)); }

// vertex's best known distance is now `distance`, through the edge from → vertex when from >= 0;
// pass INFINITY for "unreachable"
inline void set_distance(int vertex, double distance, int from = -1) {
  std::string body = detail::vertex_event("dist", vertex) + ",\"d\":";
  detail::append_number(body, distance);
  if (from >= 0) body += ",\"from\":" + std::to_string(from);
  detail::emit(body);
}

// the vertices waiting to be processed, front first (a queue, a stack, a priority queue's contents)
inline void set_frontier(const std::vector<int>& vertices) {
  std::string body = "\"e\":\"frontier\",\"items\":";
  detail::append_vertices(body, vertices);
  detail::emit(body);
}

template <typename Container>
inline void set_frontier(const Container& vertices) {
  set_frontier(std::vector<int>(vertices.begin(), vertices.end()));
}

inline void set_frontier(std::queue<int> vertices) {
  std::vector<int> items;
  for (; !vertices.empty(); vertices.pop()) items.push_back(vertices.front());
  set_frontier(items);
}

inline void set_frontier(std::stack<int> vertices) {
  std::vector<int> items;
  for (; !vertices.empty(); vertices.pop()) items.push_back(vertices.top());
  set_frontier(items);
}

// a note shown next to the current step (up to 200 characters)
inline void log(const std::string& text) {
  std::string body = "\"e\":\"log\",\"text\":";
  detail::append_string(body, text);
  detail::emit(body);
}

}  // namespace trace
}  // namespace judge
