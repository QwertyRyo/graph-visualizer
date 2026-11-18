import java.util.ArrayList;
import java.util.List;

public class Main {
  public static void main(String[] arguments) {
    List<long[]> blocks = new ArrayList<>();
    while (true) {
      blocks.add(new long[1 << 20]);
    }
  }
}
