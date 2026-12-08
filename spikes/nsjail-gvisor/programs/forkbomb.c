// Forks until fork fails, then reports how many children it got. The process limit should stop it near 64.
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int main(void) {
  int childCount = 0;
  for (int attempt = 0; attempt < 100000; attempt++) {
    pid_t childId = fork();
    if (childId == 0) {
      pause();  // children wait until the jail tears everything down
      _exit(0);
    }
    if (childId < 0) {
      printf("fork failed after %d children: %s\n", childCount, strerror(errno));
      return 0;
    }
    childCount++;
  }
  printf("fork never failed: %d children\n", childCount);
  return 1;
}
