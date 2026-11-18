// Calls ptrace; the jail's seccomp policy should make it fail with EPERM.
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/ptrace.h>

int main(void) {
  long result = ptrace(PTRACE_TRACEME, 0, NULL, NULL);
  if (result == -1) {
    printf("ptrace failed: %s\n", strerror(errno));
    return errno == EPERM ? 0 : 1;
  }
  printf("ptrace succeeded\n");
  return 1;
}
