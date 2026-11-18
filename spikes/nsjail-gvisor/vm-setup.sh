#!/usr/bin/env bash
# Sets up a fresh Ubuntu 24.04 VM with Docker and gVisor's runtime (runsc), then builds and runs the
# probe twice: on the normal runtime (baseline) and under gVisor.
# Run from this directory on the VM:  bash vm-setup.sh
set -euo pipefail

sudo apt-get update
sudo apt-get install -y docker.io curl gnupg

curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" \
  | sudo tee /etc/apt/sources.list.d/gvisor.list
sudo apt-get update
sudo apt-get install -y runsc
sudo runsc install
sudo systemctl restart docker

sudo docker build -t nsjail-probe .

echo
echo "################ baseline: normal runtime (runc) ################"
# outside gVisor, nsjail needs these; Docker's default seccomp and AppArmor profiles block namespace setup
sudo docker run --rm --cap-add SYS_ADMIN \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --cgroupns=private nsjail-probe | tee baseline.txt || true

echo
echo "################ gVisor (runsc) ################"
sudo docker run --rm --runtime=runsc --cap-add SYS_ADMIN nsjail-probe | tee gvisor.txt || true

echo
echo "Results saved to baseline.txt and gvisor.txt. Compare the Summary sections:"
echo "a check that passes in baseline.txt but fails in gvisor.txt is something gVisor doesn't support."
