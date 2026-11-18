// reports what the jailed program can see and do, as key=value lines
#include <algorithm>
#include <cstdio>
#include <dirent.h>
#include <fcntl.h>
#include <linux/capability.h>
#include <string>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <vector>

extern char** environ;

static std::string join(std::vector<std::string> items) {
  std::sort(items.begin(), items.end());
  std::string joined;
  for (const std::string& item : items) joined += (joined.empty() ? "" : ",") + item;
  return joined;
}

static std::string list_directory(const char* path) {
  std::vector<std::string> names;
  if (DIR* directory = opendir(path)) {
    while (dirent* entry = readdir(directory)) {
      std::string name = entry->d_name;
      if (name != "." && name != "..") names.push_back(name);
    }
    closedir(directory);
  }
  return join(names);
}

static int can_create(const char* path) {
  int descriptor = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (descriptor < 0) return 0;
  close(descriptor);
  unlink(path);
  return 1;
}

static int exists(const char* path) {
  struct stat information;
  return stat(path, &information) == 0 ? 1 : 0;
}

int main() {
  std::printf("uid=%d\n", static_cast<int>(getuid()));
  std::printf("gid=%d\n", static_cast<int>(getgid()));
  std::printf("no_new_privs=%d\n", prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0));
  __user_cap_header_struct header{_LINUX_CAPABILITY_VERSION_3, 0};
  __user_cap_data_struct capabilities[2]{};
  syscall(SYS_capget, &header, capabilities);
  std::printf("effective_capabilities=%u\n", capabilities[0].effective | capabilities[1].effective);
  std::printf("permitted_capabilities=%u\n", capabilities[0].permitted | capabilities[1].permitted);

  std::vector<std::string> variable_names;
  for (char** entry = environ; *entry != nullptr; ++entry) {
    std::string variable = *entry;
    variable_names.push_back(variable.substr(0, variable.find('=')));
  }
  std::printf("environment=%s\n", join(variable_names).c_str());

  int extra_descriptors = 0;
  for (int descriptor = 3; descriptor < 1024; ++descriptor) {
    if (fcntl(descriptor, F_GETFD) != -1) ++extra_descriptors;
  }
  std::printf("extra_descriptors=%d\n", extra_descriptors);

  std::printf("root=%s\n", list_directory("/").c_str());
  std::printf("etc=%s\n", list_directory("/etc").c_str());
  std::printf("opt_judge=%s\n", list_directory("/opt/judge").c_str());
  std::printf("write_tmp=%d\n", can_create("/tmp/probe"));
  std::printf("write_job=%d\n", can_create("/job/probe"));
  std::printf("write_usr=%d\n", can_create("/usr/probe"));
  std::printf("write_root=%d\n", can_create("/probe"));
  std::printf("proc=%d\n", exists("/proc/self"));
  std::printf("sys=%d\n", exists("/sys/kernel"));
  std::printf("secrets=%d\n", exists("/var/run/secrets"));
  std::printf("passwd=%d\n", exists("/etc/passwd"));
  char host_name[256] = {};
  gethostname(host_name, sizeof host_name - 1);
  std::printf("hostname=%s\n", host_name);
}
