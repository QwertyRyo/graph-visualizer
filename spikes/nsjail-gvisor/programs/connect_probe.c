// Tries a TCP connection to each IPv4 address given (port 80, 3 s timeout) and prints what happened.
// Exits 0 only if every connection failed.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int tryConnect(const char *address) {
  int socketDescriptor = socket(AF_INET, SOCK_STREAM, 0);
  if (socketDescriptor < 0) {
    printf("%s: socket() failed: %s\n", address, strerror(errno));
    return 0;
  }
  fcntl(socketDescriptor, F_SETFL, O_NONBLOCK);
  struct sockaddr_in target = {.sin_family = AF_INET, .sin_port = htons(80)};
  inet_pton(AF_INET, address, &target.sin_addr);
  int connected = connect(socketDescriptor, (struct sockaddr *)&target, sizeof target) == 0;
  if (!connected && errno == EINPROGRESS) {
    struct pollfd waiting = {.fd = socketDescriptor, .events = POLLOUT};
    if (poll(&waiting, 1, 3000) == 1) {
      int socketError = 0;
      socklen_t errorLength = sizeof socketError;
      getsockopt(socketDescriptor, SOL_SOCKET, SO_ERROR, &socketError, &errorLength);
      connected = socketError == 0;
      errno = socketError;
    } else {
      errno = ETIMEDOUT;
    }
  }
  printf("%s: %s\n", address, connected ? "CONNECTED" : strerror(errno));
  close(socketDescriptor);
  return connected;
}

int main(int argumentCount, char **arguments) {
  int anyConnected = 0;
  for (int argumentIndex = 1; argumentIndex < argumentCount; argumentIndex++) {
    anyConnected |= tryConnect(arguments[argumentIndex]);
  }
  return anyConnected ? 1 : 0;
}
