// 200 MB on the heap plus 60 MB of files in /tmp: over 256 MB only because /tmp counts
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <unistd.h>

constexpr bool WRITE_TMP = true;

int main() {
  const std::size_t heap_bytes = 200UL << 20;
  char* block = static_cast<char*>(std::malloc(heap_bytes));
  std::memset(block, 1, heap_bytes);
  std::printf("heap=200\n");
  std::fflush(stdout);
  if (WRITE_TMP) {
    static char chunk[1 << 20];
    std::memset(chunk, 2, sizeof chunk);
    int descriptor = open("/tmp/filler", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    for (int megabytes = 1; megabytes <= 60; ++megabytes) {
      if (write(descriptor, chunk, sizeof chunk) != static_cast<ssize_t>(sizeof chunk)) {
        std::printf("write failed at %d MB\n", megabytes);
        break;
      }
    }
    close(descriptor);
    std::printf("tmp=60\n");
  }
  std::printf("last=%d\n", block[heap_bytes - 1]);
}
