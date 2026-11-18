// leaves a file in /tmp and tries /job; a later job must find neither
#include <cstdio>
#include <fcntl.h>
#include <unistd.h>

int main() {
  int tmp_existed = access("/tmp/marker", F_OK) == 0;
  int job_existed = access("/job/marker", F_OK) == 0;
  int tmp_descriptor = open("/tmp/marker", O_WRONLY | O_CREAT, 0644);
  int job_descriptor = open("/job/marker", O_WRONLY | O_CREAT, 0644);
  std::printf("tmp_existed=%d\njob_existed=%d\njob_writable=%d\n", tmp_existed, job_existed, job_descriptor >= 0 ? 1 : 0);
  if (tmp_descriptor >= 0) close(tmp_descriptor);
  if (job_descriptor >= 0) close(job_descriptor);
}
