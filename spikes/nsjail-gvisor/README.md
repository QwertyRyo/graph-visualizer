# Spike: isolating each job inside a gVisor pod

The judge plan ran each compile and each run of user code in a jail inside a **gVisor** pod
(GKE Autopilot + GKE Sandbox). This spike checked what works there before anything was built on top.

**Outcome (2026-11-18): the judge moved to nsjail on a dedicated Compute Engine VM, with no
Kubernetes.** Runs 1–3 showed nsjail can't start under gVisor, and a homemade jail (`jail.sh`, below)
would have no seccomp filter. So run 4 was skipped. This folder stays as the record of why. Its checks
(network, filesystem, process and memory limits, Java peaks) become the judge's escape tests. Only
step 6 (clean up) still applies.

**Runs 1–3 (nsjail):** nsjail can't start under gVisor. gVisor has no cgroup namespace, nsjail's
netlink network setup fails (`Message sequence number mismatch`), and `prctl(PR_SET_SECUREBITS)` is
refused. GKE did accept the gVisor pod with `SYS_ADMIN`. User, mount, pid, net, uts and ipc namespaces
all work, cgroup v1 memory and pids exist, and the metadata server hands the container a token.

**Run 4 on (`jail.sh`):** the same isolation built from standard tools that work under gVisor:
`unshare` (mount/pid/net/ipc/uts), bind mounts for a minimal read-only root, `setpriv` (nobody, no
capabilities, `no_new_privs`), a cgroup per run, `prlimit` and `timeout`.

`probe.sh` runs every check and prints a PASS / FAIL / INFO table:

| Area | Checks |
|---|---|
| Outside the jail | no service-account token file, no secret-looking env vars, whether the metadata server is reachable |
| Kernel features | user namespaces, cgroup v2 delegation (memory + pids) |
| Jail basics | the jail starts; env is only PATH/HOME/LANG; runs as nobody with no capabilities and `no_new_privs`; only the jail's processes and stdio file descriptors are visible; minimal, read-only filesystem (no secrets, no runner files, no `/sys`); no network (1.1.1.1 and 169.254.169.254) |
| Limits | 2 s CPU limit; cgroup: 64 processes, 128 MB fits in 256 MB, 1 GB is stopped, files in `/tmp` count; fallback without cgroups: `RLIMIT_AS` and `RLIMIT_NPROC` |
| Java | the planned JVM flags are accepted; `javac` fits in 768 MB; `java` runs under the 512 MB cgroup, and under `RLIMIT_AS` with smaller reservations; a full heap gives a clean `OutOfMemoryError`, not a kill. Peak memory is printed for each, to set the real limits from |

The exit code is the number of failed checks.

## 1. Pick the Google Cloud project

Use a throwaway or spare project: everything below is deleted at the end.

```powershell
gcloud config set project YOUR_PROJECT_ID
gcloud services enable container.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com compute.googleapis.com
```

## 2. Build the image (Cloud Build, so no local Docker is needed)

New projects run Cloud Build as the Compute Engine default service account, which no longer gets
permissions automatically. Without this grant, the build fails with
`does not have storage.objects.get access`. Find the project number with
`gcloud projects describe YOUR_PROJECT_ID --format="value(projectNumber)"`.

```powershell
gcloud projects add-iam-policy-binding YOUR_PROJECT_ID --member=serviceAccount:PROJECT_NUMBER-compute@developer.gserviceaccount.com --role=roles/cloudbuild.builds.builder
```

Wait a minute or two for the grant to take effect, then:

```powershell
gcloud artifacts repositories create spikes --repository-format=docker --location=us-central1
gcloud builds submit spikes/nsjail-gvisor --tag us-central1-docker.pkg.dev/YOUR_PROJECT_ID/spikes/nsjail-probe:1
```

## 3. The deciding test: GKE Autopilot + GKE Sandbox

```powershell
gcloud components install kubectl gke-gcloud-auth-plugin
gcloud container clusters create-auto nsjail-spike --region us-central1
gcloud container clusters get-credentials nsjail-spike --region us-central1
```

In `pod.yaml`, replace `IMAGE` with `us-central1-docker.pkg.dev/YOUR_PROJECT_ID/spikes/nsjail-probe:1`, then:

```powershell
kubectl apply -f spikes/nsjail-gvisor/pod.yaml
kubectl get pod nsjail-probe -w
```

Autopilot first creates a gVisor node for the pod, which takes a few minutes (`kubectl describe pod
nsjail-probe` shows progress under Events). The probe itself then takes under a minute. Once it has
finished, Autopilot removes the idle node, so `kubectl logs` usually fails with an `i/o timeout`.
Read the output from Cloud Logging instead (it can take a minute to arrive):

```powershell
gcloud logging read 'resource.type="k8s_container" AND resource.labels.cluster_name="nsjail-spike" AND resource.labels.pod_name="nsjail-probe"' --order=asc --limit=500 --format="value(textPayload)"
```

To run the probe again, delete the old pod first: `kubectl delete pod nsjail-probe`.

If `kubectl apply` is **refused** (for example because Autopilot doesn't allow `SYS_ADMIN`), save the
error message: that's a result too (see the table below).

## 4. Optional: find out *why* something failed

Running the same image on a VM, on the normal runtime and under gVisor, shows whether a failure comes
from gVisor or from the probe itself:

```powershell
gcloud compute instances create nsjail-vm --zone us-central1-a --machine-type e2-medium --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud
gcloud compute scp --recurse spikes/nsjail-gvisor nsjail-vm:~ --zone us-central1-a
gcloud compute ssh nsjail-vm --zone us-central1-a --command "cd nsjail-gvisor && bash vm-setup.sh"
```

This saves `baseline.txt` and `gvisor.txt` on the VM. A check that passes in the baseline but fails
under gVisor is something gVisor doesn't support.

## 5. Decide

| Result | Decision |
|---|---|
| Everything passes on Autopilot | Keep the plan: `jail.sh` inside gVisor |
| Isolation passes but the cgroup memory or process limit isn't enforced | Use the rlimit fallback if its checks pass (including Java under `RLIMIT_AS`) |
| Neither cgroup nor rlimit limits are enforced, or isolation checks fail | Use the plan's fallback: nsjail on dedicated Compute Engine VMs (Container-Optimized OS), where the VM boundary takes gVisor's place |
| Only the Java checks fail | Adjust the JVM flags or memory limits using the printed peaks, and run it again |

Write the outcome, the peaks and the date into the plan's Part 2.

## 6. Clean up (everything here costs money while it exists)

```powershell
kubectl delete pods --all
gcloud container clusters delete nsjail-spike --region us-central1
gcloud compute instances delete nsjail-vm --zone us-central1-a
gcloud artifacts repositories delete spikes --location=us-central1
```
