// prints 100 MB
#include <cstdio>
#include <string>

int main() {
  std::string line(1023, 'x');
  for (int line_number = 0; line_number < 100 * 1024; ++line_number) std::puts(line.c_str());
}
