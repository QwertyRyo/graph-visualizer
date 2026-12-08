// touches 2 GB, 64 MB at a time
#include <cstdio>
#include <cstdlib>
#include <cstring>

int main() {
  const std::size_t chunk_bytes = 64UL << 20;
  for (int megabytes = 64; megabytes <= 2048; megabytes += 64) {
    char* chunk = static_cast<char*>(std::malloc(chunk_bytes));
    if (chunk == nullptr) {
      std::printf("malloc failed at %d MB\n", megabytes);
      return 0;
    }
    std::memset(chunk, 1, chunk_bytes);
    std::printf("allocated %d MB\n", megabytes);
    std::fflush(stdout);
  }
  std::printf("allocated everything\n");
}
