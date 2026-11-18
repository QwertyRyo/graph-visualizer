// each thread counts toward the jail's limit of 64 processes and threads
public class Main {
  public static void main(String[] arguments) throws Exception {
    for (int threadIndex = 0; threadIndex < 200; threadIndex++) {
      Thread sleeper = new Thread(() -> {
        try {
          Thread.sleep(60_000);
        } catch (InterruptedException interrupted) {
          return;
        }
      });
      sleeper.setDaemon(true);
      sleeper.start();
    }
    System.out.println("started every thread");
  }
}
