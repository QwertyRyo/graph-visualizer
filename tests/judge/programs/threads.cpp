// std::thread goes through clone3, which the jail answers with ENOSYS so glibc falls back to clone
#include <cstdio>
#include <thread>
#include <vector>

int main() {
  std::vector<std::thread> workers;
  int finished[4] = {0, 0, 0, 0};
  for (int worker_index = 0; worker_index < 4; ++worker_index) {
    workers.emplace_back([&finished, worker_index] { finished[worker_index] = 1; });
  }
  for (std::thread& worker : workers) worker.join();
  std::printf("threads=%d\n", finished[0] + finished[1] + finished[2] + finished[3]);
}
