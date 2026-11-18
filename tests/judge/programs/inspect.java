import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.TreeSet;

// reports what the JVM can see, as key=value lines
public class Main {
  public static void main(String[] arguments) throws Exception {
    for (String line : Files.readAllLines(Path.of("/proc/self/status"))) {
      String[] parts = line.split(":\\s*", 2);
      if (parts.length == 2 && (parts[0].equals("Uid") || parts[0].equals("CapEff") || parts[0].equals("CapBnd")
          || parts[0].equals("NoNewPrivs") || parts[0].equals("Seccomp"))) {
        System.out.println(parts[0] + "=" + parts[1].trim());
      }
    }
    System.out.println("environment=" + String.join(",", new TreeSet<>(System.getenv().keySet())));
    try (Socket socket = new Socket()) {
      socket.connect(new InetSocketAddress("1.1.1.1", 80), 2000);
      System.out.println("internet=connected");
    } catch (Exception blocked) {
      System.out.println("internet=blocked");
    }
  }
}
