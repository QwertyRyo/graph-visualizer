// tries to open TCP connections; inside the jail there is no network at all
#include <arpa/inet.h>
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

static const char* try_connect(const char* address, int port) {
  int socket_descriptor = socket(AF_INET, SOCK_STREAM, 0);
  if (socket_descriptor < 0) return "blocked";
  sockaddr_in target{};
  target.sin_family = AF_INET;
  target.sin_port = htons(port);
  inet_pton(AF_INET, address, &target.sin_addr);
  // wait at most 2 s, so a silently dropped connection can't hang the test
  fcntl(socket_descriptor, F_SETFL, O_NONBLOCK);
  const char* outcome = "blocked";
  if (connect(socket_descriptor, reinterpret_cast<sockaddr*>(&target), sizeof target) == 0) {
    outcome = "connected";
  } else if (errno == EINPROGRESS) {
    pollfd waiting{socket_descriptor, POLLOUT, 0};
    int socket_error = 0;
    socklen_t error_size = sizeof socket_error;
    if (poll(&waiting, 1, 2000) > 0 && getsockopt(socket_descriptor, SOL_SOCKET, SO_ERROR, &socket_error, &error_size) == 0 &&
        socket_error == 0) {
      outcome = "connected";
    }
  }
  close(socket_descriptor);
  return outcome;
}

int main() {
  std::printf("internet=%s\n", try_connect("1.1.1.1", 80));
  std::printf("metadata=%s\n", try_connect("169.254.169.254", 80));
  std::printf("loopback=%s\n", try_connect("127.0.0.1", 5432));
  std::printf("docker_host=%s\n", try_connect("172.17.0.1", 5432));
}
