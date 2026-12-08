// A C++ program gets no threads: the run jail refuses clone, so std::thread throws
#include <cstdio>
#include <system_error>
#include <thread>

int main() {
  try {
    std::thread worker([] {});
    worker.join();
    std::printf("threads=started\n");
  } catch (const std::system_error& error) {
    std::printf("threads=refused\n");
  }
}
