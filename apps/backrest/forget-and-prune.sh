#!/bin/sh
# REAL restic forget + prune for PVC snapshots (K8S-4).
#
# Grouped by paths (not host). Control-plane tags are untouched.
# Prereqs (same as forget-dry-run.sh):
#   - scale DaemonSet restic to 0 / pause it
#   - pause Backrest (Argo self-heal will fight a plain scale — suspend the
#     Application or keep replicas=0 for the duration)
#   - no other repo locks
#
# Prefer the one-shot Job pattern used in ops, or:
#   kubectl -n backrest exec -i deploy/backrest -- sh -s < apps/backrest/forget-and-prune.sh
#
# Never mix --dry-run with this script.

set -eu

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY must be set}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD must be set}"

KEEP_DAILY=7
KEEP_WEEKLY=4
KEEP_MONTHLY=12
KEEP_YEARLY=1

echo "[forget] repository: ${RESTIC_REPOSITORY}"
echo "[forget] policy per path: daily=${KEEP_DAILY} weekly=${KEEP_WEEKLY} monthly=${KEEP_MONTHLY} yearly=${KEEP_YEARLY}"

restic forget \
  --verbose \
  --tag pvc \
  --group-by paths \
  --keep-daily "$KEEP_DAILY" \
  --keep-weekly "$KEEP_WEEKLY" \
  --keep-monthly "$KEEP_MONTHLY" \
  --keep-yearly "$KEEP_YEARLY"

echo "[prune] starting"
restic prune
echo "[prune] done"
restic snapshots --tag pvc --compact | wc -l
restic stats --mode raw-data
