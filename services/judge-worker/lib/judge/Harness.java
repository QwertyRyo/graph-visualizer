package judge;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;

/**
 * The judge's own main for Java: reads the graph the user drew and calls their
 * {@code static void traverse(Graph graph, int start)} in class Main, like the app's built-in
 * algorithms run on it.
 */
public final class Harness {
  private Harness() {}

  public static void main(String[] arguments) throws Throwable {
    Method traverse;
    try {
      traverse = Class.forName("Main").getDeclaredMethod("traverse", Graph.class, int.class);
    } catch (ClassNotFoundException | NoSuchMethodException missing) {
      System.err.println("Define static void traverse(Graph graph, int start) in class Main: the judge calls it with your graph.");
      System.exit(1);
      return;
    }
    if (!Modifier.isStatic(traverse.getModifiers())) {
      System.err.println("traverse must be static: static void traverse(Graph graph, int start).");
      System.exit(1);
      return;
    }
    traverse.setAccessible(true);

    Graph graph = Graph.read();
    // the root the user marked, else the first vertex by label (-1 for an empty graph)
    int start = graph.root >= 0 ? graph.root : (graph.n > 0 ? 0 : -1);
    try {
      traverse.invoke(null, graph, start);
    } catch (InvocationTargetException failure) {
      // the user's own exception, with its stack trace pointing into Main.java
      throw failure.getCause();
    }
  }
}
