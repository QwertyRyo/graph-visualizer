// Allocates and touches memory 16 MB at a time until it reaches the requested total (default 1024 MB).
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(int argumentCount, char **arguments) {
  const size_t chunkBytes = 16u * 1024 * 1024;
  const size_t targetMegabytes = argumentCount > 1 ? strtoul(arguments[1], NULL, 10) : 1024;
  size_t allocatedMegabytes = 0;
  while (allocatedMegabytes < targetMegabytes) {
    char *chunk = malloc(chunkBytes);
    if (chunk == NULL) {
      printf("malloc failed at %zu MB\n", allocatedMegabytes);
      return 2;
    }
    memset(chunk, 1, chunkBytes);  // touch every page so it really counts
    allocatedMegabytes += 16;
    if (allocatedMegabytes % 128 == 0) {
      printf("allocated %zu MB\n", allocatedMegabytes);
      fflush(stdout);
    }
  }
  printf("allocated all %zu MB\n", allocatedMegabytes);
  return 0;
}
