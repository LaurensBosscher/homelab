#!/bin/bash
# LED health indicator: green = all healthy, red = degraded
# Host units only below — containerized services are covered by the
# podman loop (every rootful container must be Up + healthy).
# A deliberately stopped container also means red; remove it if retired.
SERVICES="earlyoom stick-nftables zram-swap"
GREEN=/sys/class/leds/green:wlan/brightness
RED=/sys/class/leds/red:power/brightness
BLUE=/sys/class/leds/blue:wan/brightness
fail=0
for s in $SERVICES; do
  systemctl is-active --quiet "$s" || fail=1
done
# every existing container: running ("Up ..."), and healthy when it has a
# healthcheck — health lives in Status "(healthy)" in podman 5.x (no .Health field)
cout=$(podman ps -a --format '{{.Status}}' 2>/dev/null); rc=$?
if [ $rc -ne 0 ] || [ -z "$cout" ]; then
  fail=1
else
  bad=$(printf '%s\n' "$cout" | awk '{
    if ($1 != "Up") { c++; next }
    if (index($0, "(")) {
      t = $0; sub(/^.*\(/, "", t); sub(/\).*$/, "", t)
      if (t != "healthy") c++
    }
  } END { print c + 0 }')
  [ "$bad" -eq 0 ] || fail=1
fi
if [ "$fail" = 0 ]; then
  echo 1 > "$GREEN"; echo 0 > "$RED"; echo 0 > "$BLUE"
else
  echo 0 > "$GREEN"; echo 1 > "$RED"; echo 0 > "$BLUE"
fi
