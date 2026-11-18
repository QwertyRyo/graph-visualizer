import java.nio.ByteBuffer;

// off the heap: -XX:MaxDirectMemorySize stops this
public class Main {
  public static void main(String[] arguments) {
    ByteBuffer buffer = ByteBuffer.allocateDirect(64 << 20);
    System.out.println(buffer.capacity());
  }
}
