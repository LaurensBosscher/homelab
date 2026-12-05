#!/bin/sh
# Restic forget DRY RUN for PVC snapshots only.
#
# Retention is grouped by snapshot paths, never by host. The DaemonSet used to
# record the pod name as the restic host, so grouping by host would split one
# dataset into dozens of groups and delete almost nothing (or, worse, treat
# each ephemeral host as its own dataset). `--group-by paths` makes each PVC
# directory its own retention group regardless of which node or pod wrote it.
#
# Only snapshots tagged `pvc` are considered. The control-plane snapshots use
# --tag control-plane and are outside this policy.
#
# This script never deletes anything: --dry-run is hardcoded and there is no
# prune. Review the output, then change the policy here deliberately.
#
# Run it inside the backrest pod, which already has restic, RESTIC_REPOSITORY,
# RESTIC_PASSWORD and the B2 credentials:
#
#   kubectl -n backrest exec -i deploy/backrest -- sh -s < apps/backrest/forget-dry-run.sh
#
# Lock coordination before any future REAL run:
#   1. Read the output below for every PVC path and confirm the kept snapshots.
#   2. Stop snapshot writers: kubectl -n backrest scale daemonset/restic --replicas=0
#      and wait until the restic pods are gone.
#   3. In Backrest, wait until no index/check/prune operation is running for the
#      k3s-pvcs repo; those take their own repo locks.
#   4. Run with --dry-run removed; never add --prune in the same step. Prune is
#      destructive and needs its own reviewed window.
#   5. Restore the DaemonSet: kubectl -n backrest scale daemonset/restic --replicas=1
#
# If restic reports a stale lock, confirm it is stale with
# `restic list locks`/Backrest before running `restic unlock`. Never unlock
# while a backup or Backrest operation is running.

set -eu

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY must be set}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD must be set}"

# One retention policy for every PVC dataset. Adjust here, then review again.
KEEP_DAILY=7
KEEP_WEEKLY=4
KEEP_MONTHLY=12
KEEP_YEARLY=1

echo "[forget-dry-run] repository: ${RESTIC_REPOSITORY}"
echo "[forget-dry-run] policy per path: daily=${KEEP_DAILY} weekly=${KEEP_WEEKLY} monthly=${KEEP_MONTHLY} yearly=${KEEP_YEARLY}"
echo "[forget-dry-run] PVC snapshots only (--tag pvc), grouped by paths"

restic forget \
  --dry-run \
  --verbose \
  --tag pvc \
  --group-by paths \
  --keep-daily "$KEEP_DAILY" \
  --keep-weekly "$KEEP_WEEKLY" \
  --keep-monthly "$KEEP_MONTHLY" \
  --keep-yearly "$KEEP_YEARLY"

echo "[forget-dry-run] dry run complete: nothing was deleted and no prune ran"
