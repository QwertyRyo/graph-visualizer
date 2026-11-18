package judge;

import java.util.Collection;

/**
 * Reports what your algorithm does, so the app can animate it. Each call prints one line like
 * {@code @@ {"e":"visit","v":3}}; anything else you print appears in the app's console.
 */
public final class Trace {
  private Trace() {}

  /** The vertex is seen for the first time, as a start vertex. */
  public static void discover(int vertex) {
    emit(vertexEvent("discover", vertex));
  }

  /** The vertex is seen for the first time, reached through the edge from → vertex. */
  public static void discover(int vertex, int from) {
    emit(vertexEvent("discover", vertex) + ",\"from\":" + from);
  }

  /** The vertex is being processed. */
  public static void visit(int vertex) {
    emit(vertexEvent("visit", vertex));
  }

  /** Everything reachable from the vertex is done (depth-first search). */
  public static void finish(int vertex) {
    emit(vertexEvent("finish", vertex));
  }

  /** The edge from → to joins the tree (spanning trees, search trees). */
  public static void treeEdge(int from, int to) {
    emit(edgeEvent("tree", from, to));
  }

  /** The edge from → to was considered and left out. */
  public static void rejectEdge(int from, int to) {
    emit(edgeEvent("reject", from, to));
  }

  /** The edge from → to leads back to an ancestor (a cycle). */
  public static void backEdge(int from, int to) {
    emit(edgeEvent("back", from, to));
  }

  /** The vertex's best known distance; pass Double.POSITIVE_INFINITY for "unreachable". */
  public static void setDistance(int vertex, double distance) {
    emit(vertexEvent("dist", vertex) + ",\"d\":" + number(distance));
  }

  /** The vertex's best known distance, reached through the edge from → vertex. */
  public static void setDistance(int vertex, double distance, int from) {
    emit(vertexEvent("dist", vertex) + ",\"d\":" + number(distance) + ",\"from\":" + from);
  }

  /** The vertices waiting to be processed, front first. */
  public static void setFrontier(Collection<Integer> vertices) {
    StringBuilder items = new StringBuilder("[");
    for (Integer vertex : vertices) {
      if (items.length() > 1) items.append(',');
      items.append(vertex.intValue());
    }
    emit("\"e\":\"frontier\",\"items\":" + items.append(']'));
  }

  /** The vertices waiting to be processed, front first. */
  public static void setFrontier(int... vertices) {
    StringBuilder items = new StringBuilder("[");
    for (int position = 0; position < vertices.length; position++) {
      if (position > 0) items.append(',');
      items.append(vertices[position]);
    }
    emit("\"e\":\"frontier\",\"items\":" + items.append(']'));
  }

  /** A note shown next to the current step (up to 200 characters). */
  public static void log(String text) {
    emit("\"e\":\"log\",\"text\":" + jsonString(text));
  }

  private static String vertexEvent(String kind, int vertex) {
    return "\"e\":\"" + kind + "\",\"v\":" + vertex;
  }

  private static String edgeEvent(String kind, int from, int to) {
    return "\"e\":\"" + kind + "\",\"u\":" + from + ",\"v\":" + to;
  }

  // JSON has no infinity: null means "unreachable"
  private static String number(double value) {
    if (Double.isInfinite(value) || Double.isNaN(value)) return "null";
    if (value == Math.rint(value) && Math.abs(value) < 1e15) return Long.toString((long) value);
    return Double.toString(value);
  }

  private static String jsonString(String text) {
    StringBuilder out = new StringBuilder("\"");
    for (int position = 0; position < text.length(); position++) {
      char character = text.charAt(position);
      switch (character) {
        case '"' -> out.append("\\\"");
        case '\\' -> out.append("\\\\");
        case '\n' -> out.append("\\n");
        case '\r' -> out.append("\\r");
        case '\t' -> out.append("\\t");
        default -> {
          // control characters and everything outside ASCII, so the event survives any output encoding
          if (character < 0x20 || character > 0x7e) out.append(String.format("\\u%04x", (int) character));
          else out.append(character);
        }
      }
    }
    return out.append('"').toString();
  }

  // one event per line, flushed so the events before a crash or a timeout still arrive
  private static void emit(String body) {
    System.out.print("@@ {" + body + "}\n");
    System.out.flush();
  }
}
