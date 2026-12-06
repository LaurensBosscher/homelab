# Ayaneo 2 — deferred todos (from Fable review)

Host: Ayaneo 2 @ `192.168.1.112` (hostname varies). SSH: `lbosscher`. Not a K3s node.

Owner already accepted **mitigations=off** on the homelab; treat AYA-1 the same unless revisited.

## Open / actionable

| ID | Sev | Work |
|---|---|---|
| **AYA-6** | Medium | Full-disk encryption — defer until free space + backups + recovery media exist. Do **not** convert in-place at ~94% usage. |
| **AYA-7** | Low | Secure Boot enrollment per ublue/Bazzite guidance (module signing). Not blanket sbctl key replacement. |
| **AYA-8** | Medium | Disk ~94% — reclaim unused Steam/Emulation titles/runtimes (need a keep/drop list). ~31 GiB free is not ENOSPC yet. |
| **AYA-9** | Low | Preserve gamescope backtrace before plugin/profile churn. |
| **AYA-10** | Low | Btrfs scrub reporting — do not assume an Arch scrub timer exists on Bazzite. |
| **AYA-13** | Low | Identify which Decky/plugin feature actually fails before reinstall/reset. |
| **AYA-14** | Low | Bound/remove `systemd-networkd-wait-online` only after checking dependents. |
| **AYA-22** | Info | Firmware only with board-specific vendor guidance (LVFS absence ≠ no update). |

## Already handled earlier (do not re-open casually)

- **AYA-2** password / SSH path (changed when reachable).
- **AYA-3** Syncthing GUI → loopback/tunnel direction.
- **AYA-4** trusted-home vs untrusted Wi-Fi zones (preserve 22000/UDP if Syncthing QUIC).
- **AYA-5** restore one updater (`rpm-ostreed-automatic` / chosen mechanism).

## Explicitly no action (review)

AYA-11, AYA-12, AYA-15–21, AYA-23; **AYA-17** REJECT (historical crash loop already resolved).

## Notes

- Portable theft risk (AYA-6) is real; login passwords do not protect an offline disk.
- Reclaim (AYA-8) before encryption (AYA-6) or Secure Boot experiments (AYA-7).
