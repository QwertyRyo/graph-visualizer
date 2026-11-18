import java.util.ArrayList;
import java.util.List;

// Fills the heap 8 MB at a time until the JVM throws OutOfMemoryError, which should be a clean,
// catchable error and not a kill by the cgroup.
public class HeapFill {
  public static void main(String[] arguments) {
    List<byte[]> blocks = new ArrayList<>();
    try {
      while (true) {
        blocks.add(new byte[8 * 1024 * 1024]);
      }
    } catch (OutOfMemoryError error) {
      int megabytes = blocks.size() * 8;
      blocks.clear();
      System.out.println("OutOfMemoryError after " + megabytes + " MB");
    }
  }
}
