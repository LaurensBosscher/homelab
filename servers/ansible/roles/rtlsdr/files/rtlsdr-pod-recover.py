#!/usr/bin/python3
"""Replace a climate-sensors pod stuck on a stale RTL-SDR USB allocation.

generic-device-plugin hands kubelet a /dev/bus/usb/BBB/DDD node once, when the
pod is admitted. After the stick re-enumerates, kubelet keeps generating the
container spec with the old node and rtl-433 fails forever (CreateContainerError
alternating with CrashLoopBackOff). Only a fresh pod gets the current node.
Managed by Ansible role rtlsdr.
"""
import datetime
import json
import os
import re
import subprocess
import sys
import time

K3S = "/usr/local/bin/k3s" if os.path.exists("/usr/local/bin/k3s") else "k3s"
NAMESPACE = "climate-sensors"
SELECTOR = "app=climate-sensors"
CONTAINER = "rtl-433"
NODE = "bazzite"
DEVICE = "devic.es/rtlsdr"
VENDOR = "0bda"
PRODUCT = "2838"
USB_DIR = "/sys/bus/usb/devices"
COOLDOWN_FILE = "/run/rtlsdr-pod-recover.last"
COOLDOWN_SECONDS = 300
EVENT_WINDOW_SECONDS = 600
KUBECTL_TIMEOUT = 10
USB_MISSING_RE = re.compile(r"/dev/bus/usb/\d+/\d+: no such file or directory")
USB_PATH_RE = re.compile(r"/dev/bus/usb/\d+/\d+")


def kubectl_json(*args):
    cmd = [K3S, "kubectl", *args, "-o", "json"]
    try:
        res = subprocess.run(
            cmd, capture_output=True, text=True, timeout=KUBECTL_TIMEOUT, check=False
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    try:
        return json.loads(res.stdout)
    except ValueError:
        return None


def stick_in_sysfs():
    try:
        entries = os.listdir(USB_DIR)
    except OSError:
        return False
    for name in entries:
        if ":" in name:
            continue
        path = os.path.join(USB_DIR, name)
        try:
            with open(os.path.join(path, "idVendor"), encoding="ascii") as fh:
                vendor = fh.read().strip().lower()
            with open(os.path.join(path, "idProduct"), encoding="ascii") as fh:
                product = fh.read().strip().lower()
        except OSError:
            continue
        if vendor == VENDOR and product == PRODUCT:
            return True
    return False


def device_advertised():
    node = kubectl_json("get", "node", NODE)
    if not node:
        return False
    allocatable = (node.get("status") or {}).get("allocatable") or {}
    try:
        return int(allocatable.get(DEVICE, "0")) >= 1
    except (TypeError, ValueError):
        return False


def missing_usb_path(text):
    """Return the stale /dev/bus/usb path if the text reports it missing now."""
    if not text:
        return None
    match = USB_MISSING_RE.search(text)
    if not match:
        return None
    path = USB_PATH_RE.search(match.group(0)).group(0)
    return path if not os.path.exists(path) else None


def parse_time(value):
    if not value:
        return None
    try:
        return datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def event_timestamp(event):
    stamps = []
    for value in (event.get("lastTimestamp"), event.get("eventTime"), event.get("firstTimestamp")):
        ts = parse_time(value)
        if ts is not None:
            stamps.append(ts)
    series = event.get("series") or {}
    ts = parse_time(series.get("lastObservedTime"))
    if ts is not None:
        stamps.append(ts)
    ts = parse_time((event.get("metadata") or {}).get("creationTimestamp"))
    if ts is not None:
        stamps.append(ts)
    return max(stamps) if stamps else None


def recent_missing_usb_event(pod_name, now):
    events = kubectl_json("-n", NAMESPACE, "get", "events")
    if not events:
        return None
    for event in events.get("items", []):
        involved = event.get("involvedObject") or {}
        if involved.get("kind") != "Pod" or involved.get("name") != pod_name:
            continue
        path = missing_usb_path(event.get("message") or "")
        if not path:
            continue
        ts = event_timestamp(event)
        if ts is not None and 0 <= now - ts <= EVENT_WINDOW_SECONDS:
            return path
    return None


def rtl_container_status(pod):
    for status in (pod.get("status") or {}).get("containerStatuses") or []:
        if status.get("name") == CONTAINER:
            return status
    return None


def awaiting_stale_allocation(pod, now):
    """Return a description when rtl-433 is only failing on a stale USB path."""
    status = rtl_container_status(pod)
    if not status:
        return None
    waiting = (status.get("state") or {}).get("waiting") or {}
    reason = waiting.get("reason") or ""
    if reason == "CreateContainerError":
        path = missing_usb_path(waiting.get("message") or "")
        if not path:
            path = recent_missing_usb_event(pod["metadata"]["name"], now)
        return f"{reason} ({path})" if path else None
    if reason == "CrashLoopBackOff":
        # Backoff after a crash also hits pods failing for unrelated reasons;
        # only act when the pod's recent kubelet events point at the stale path.
        path = recent_missing_usb_event(pod["metadata"]["name"], now)
        return f"{reason} with recent missing-device event ({path})" if path else None
    return None


def in_cooldown(now):
    try:
        with open(COOLDOWN_FILE, encoding="ascii") as fh:
            last = float(fh.read().strip())
    except (OSError, ValueError):
        return False
    return 0 <= now - last < COOLDOWN_SECONDS


def mark_cooldown(now):
    try:
        with open(COOLDOWN_FILE, "w", encoding="ascii") as fh:
            fh.write(str(int(now)))
    except OSError:
        pass


def active_pods():
    data = kubectl_json("-n", NAMESPACE, "get", "pods", "-l", SELECTOR)
    if not data:
        return []
    return [
        pod
        for pod in data.get("items", [])
        if not (pod.get("metadata") or {}).get("deletionTimestamp")
    ]


def main():
    if not stick_in_sysfs():
        return 0
    if not device_advertised():
        return 0
    now = time.time()
    if in_cooldown(now):
        return 0
    for pod in active_pods():
        name = (pod.get("metadata") or {}).get("name")
        if not name:
            continue
        detail = awaiting_stale_allocation(pod, now)
        if not detail:
            continue
        try:
            res = subprocess.run(
                [K3S, "kubectl", "-n", NAMESPACE, "delete", "pod", name, "--wait=false"],
                capture_output=True,
                text=True,
                timeout=KUBECTL_TIMEOUT,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            return 0
        if res.returncode == 0:
            mark_cooldown(now)
            print(f"deleted pod {name}: rtl-433 {detail}", flush=True)
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
