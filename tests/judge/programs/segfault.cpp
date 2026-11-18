#include <cstdio>

int main() {
  std::fprintf(stderr, "about to crash\n");
  volatile int* nowhere = nullptr;
  return *nowhere;
}
