// forks until the process limit stops it, then reports how many children it got
#include <cstdio>
#include <unistd.h>

int main() {
  int children = 0;
  while (children < 10000) {
    pid_t child = fork();
    if (child < 0) break;
    if (child == 0) {
      pause();
      _exit(0);
    }
    ++children;
  }
  std::printf("children=%d\n", children);
}
