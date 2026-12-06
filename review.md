# Independent homelab audit review

## Review basis

Read-only review; no host/repo changes or exploit attempts. Priority findings were checked against live configuration/listeners and repository intent. AYANEO remained unreachable over SSH and ICMP; its findings could not be independently checked.

**CONFIRMED** = corroborated; **ADJUST** = fact substantially valid but severity/fix needs correction; **REJECT** = false or not actionable; **UNVERIFIED** = auditor evidence only. “—” means no actionable severity. Future exploitation/failure consequences are **[INFERENCE]**, not experimentally demonstrated.

## A. Per-ID verdicts

| ID | Verdict | Final severity | Note |
|---|---|---|---|
| BZ-1 | ADJUST | High | Permissive confirmed. Recent relabeling stopped observed AVCs, but restore enforcing through a monitored maintenance change—not a blind full-role replay. |
| BZ-2 | ADJUST | Medium | `mitigations=off` and vulnerable states confirmed. Remove only that argument; the claimed 2–5% performance cost is unmeasured. |
| BZ-3 | ADJUST | **High** | Password auth confirmed; additional check identified the distro-default password on the sudo-capable account. Change it, not merely SSH configuration. |
| BZ-4 | ADJUST | Medium | Missing mount dependency confirmed. Existing local PVs may fail rather than silently relocate; new provisioning/DirectoryOrCreate hostPaths can still populate root storage. |
| BZ-5 | ADJUST | Medium | 50 MB image override confirmed. Use a later `[Journal]` drop-in; editing the main file alone cannot override it. |
| BZ-6 | ADJUST | Low | Failed bootloader update is real. Diagnose migration failure and obtain ESP backup/recovery access before updating; do not mask the failing step. |
| BZ-7 | ADJUST | Medium | Missing cert/OOM artifacts confirmed. Unguarded package tasks are incompatible with Atomic; “never applied” remains an inference, not established history. |
| BZ-8 | ADJUST | Info | Tuning drift confirmed, but no demonstrated performance problem. `page-cluster=0` is not inherently “worst of both worlds,” especially with compressed swap. |
| BZ-9 | ADJUST | Low | SMART failures confirmed. Prefer a narrowly scoped root SMART collector/alert; granting disk access plus SYS_ADMIN substantially broadens privileges. |
| BZ-10 | ADJUST | Info | Boot optimization, not a dependability fault. Do not blanket-mask power-management services without preserving their intended power policy. |
| BZ-11 | DONE | Low | Live `kptr_restrict=1` via `/etc/sysctl.d/60-kptr.conf` (role `system-hardening`). Chose 1 over 2 to keep privileged debugging usable. |
| BZ-12 | CONFIRMED | Low | Local-time RTC is inappropriate for this Linux-only server; UTC is the correct fix. |
| BZ-13 | CONFIRMED | Low | Unused PCP packages/logs are cleanup candidates; remove packages through rpm-ostree, retaining wanted historical data first. |
| BZ-14 | CONFIRMED | Low | Games fstab entry confirmed. Remove if unused; it is not a current storage failure. |
| BZ-15 | UNVERIFIED | Info | Reported watch/compaction noise does not establish database trouble; investigate only worsening rates or functional symptoms. |
| BZ-16 | UNVERIFIED | Info | Small cumulative TX-error count does not prove USB instability. Measure its rate with adequate retained logs. |
| BZ-17 | UNVERIFIED | Info | A policy choice; do not combine key enrollment with an unprepared bootloader repair. |
| BZ-18 | ADJUST | Info | `-a never,task` confirmed. Add tailored audit rules if needed; blanket root-exec auditing would create substantial noise/write load. |
| BZ-19 | UNVERIFIED | Info | Reported PSI warnings alone warrant no change; do not disable intentional lingering sessions merely to suppress them. |
| K8S-1 | ADJUST | Medium | Single DNS replica confirmed. Fix the ineffective CoreDNS configuration; **two etcd servers are not an HA solution—use three** if changing architecture. |
| K8S-2 | ADJUST | Low | Only shiori uses RollingUpdate with a PVC. Recreate is appropriate; concurrent SQLite access does not automatically imply corruption. |
| K8S-3 | CONFIRMED | Medium | Listenarr origin/service port mismatch is real. Correct the tunnel origin to 4545 and regenerate its deployed configuration. |
| K8S-4 | DONE | Low | Real forget+prune ran 2026-12-06 (`apps/backrest/forget-and-prune.sh`, Job `restic-forget-prune`): path-grouped PVC retention → 528 snaps kept, ~11.7 GiB pruned, repo ~19.9 GiB. Writers restored. |
| K8S-5 | CONFIRMED | Low | Script exports RESTIC_HOSTNAME but never passes it. Add explicit `--host "$RESTIC_HOSTNAME"`; RESTIC_HOST is the supported alternative. |
| K8S-6 | ADJUST | Medium | Auth disabled confirmed; repository credentials/deletion operations justify more than low. Use supported Backrest authentication and adapt the indexer accordingly. |
| K8S-7 | ADJUST | Low | No PSA enforcement confirmed. Blanket baseline enforcement would reject current hostPath, spc_t and privileged/NET_ADMIN workloads on recreation. Start audit/warn and handle exceptions. |
| K8S-8 | CONFIRMED | Low | Remove unnecessary default-SA token mounts; retain tokens for workloads that actually call the API. |
| K8S-9 | CONFIRMED | Low | Stale kubelet Service exists. Remove the specifically identified orphan resources, not broad selector-matched resources. |
| K8S-10 | ADJUST | Low | Unused claim is **not empty**: approximately 47 MB/1,273 files. Archive/verify obsolete data before Delete-reclaim PVC removal. |
| K8S-11 | UNVERIFIED | Info | Limits overcommit with healthy requests/usage is not itself a defect. Avoid arbitrary limit reductions. |
| K8S-12 | ADJUST | Info | Missing requests merit workload-specific review; missing CPU limits are not inherently harmful. The reported container arithmetic is inconsistent. |
| K8S-13 | UNVERIFIED | Info | Absence of a namespace-wide default-deny does not prove upstream per-pod policies leave a gap; evaluate selectors and required flows first. |
| K8S-14 | ADJUST | Low | Broad dashboard RBAC deserves explicit acceptance/least-privilege review, but existing application auth plus Access limits exposure. |
| K8S-15 | ADJUST | Info | Supported-version lag is nonurgent. Upgrade **server first, then agents**, not bazzite last; account for single-server downtime. |
| K8S-16 | **REJECT** | — | Live CoreDNS imports the Blocky override; forward metrics show traffic to 10.43.0.53. **Do not scale Blocky to zero.** |
| K8S-17 | UNVERIFIED | Info | Reported notification-condition logging is not delivery failure. Avoid suppressing logs before confirming actual delivery. |
| K8S-18 | UNVERIFIED | Info | Recovered QUIC reconnects without service impact are monitoring observations, not an incident. |
| K8S-19 | ADJUST | Low | Random timer separation is not serialization: upcoming London reboots were only about five minutes apart. Gate the second on first-node recovery. |
| LDN-1 | ADJUST | Medium | Password/root auth confirmed, but SSH is firewall-restricted—not anonymously internet-open. Correct first-match drop-ins while preserving root key/certificate access. |
| LDN-2 | ADJUST | Medium | Privileged account confirmed, but “never used” is false: VMware guest-operation validations exist. Migration provenance found; remove sudoers/key access too if retiring it. |
| LDN1-3 | ADJUST | Low | Version drift confirmed: 1.7.4 versus 1.7.8. “19 months behind” unsupported; a CrowdSec role already exists but does not upgrade present packages. |
| LDN-4 | ADJUST | Low | Stale IPs confirmed. They do not grant general SSH access; prune live allowlists from current inventory without asserting an unproven last-deploy date. |
| LDN1-5 | ADJUST | Medium | Tight /boot headroom confirmed. Remove unused kernel-ml after checking boot entries; `--oldinstallonly` may remove nothing with these separate package families. |
| LDN-6 | ADJUST | Low | Unused kernel-ml is drift, not a reason to switch production kernels. Remove its installation task/packages while retaining working Alma kernels. |
| LDN-7 | ADJUST | Low | Missing `[Journal]` makes configured limits ineffective. No current journal-space emergency; consolidate into a proper managed drop-in. |
| LDN1-8 | ADJUST | Low | Nonsecurity-update backlog is consistent with security-only policy, not proof security fixes are missing. Schedule controlled full updates after /boot cleanup. |
| LDN-9 | ADJUST | Info | Historical ~70-second outage with recovery, not an ongoing medium incident. Maintenance correlation remains unproven. |
| LDN-10 | CONFIRMED | Low | Stale/self-referential NTP configuration deserves cleanup; filter the current host from shared fallback-server lists. |
| LDN-11 | ADJUST | Low | Duplicate manifestation of LDN-4; remove obsolete 9100 allowance during that cleanup. No listener means no current exporter exposure. |
| LDN-12 | ADJUST | Info | Boot-success flag alone does not establish or provide automatic kernel rollback. Do not promise fallback from adding one flag-setting unit. |
| LDN-13 | **REJECT** | — | Bouncer already has built-in rotation: 100 MB, three backups, compression/retention. Missing logrotate entry is not a defect. |
| LDN1-14 | CONFIRMED | Low | DNF-cache cleanup is reasonable optional housekeeping, not an active capacity incident. |
| LDN1-15 | ADJUST | Info | Isolated resolved bind conflict is not a security finding. Check recurrence after configuration consolidation. |
| LDN-16 | ADJUST | Low | Identical machine-ID hashes confirmed. `systemd-machine-id-setup --commit` does **not** generate a new ID; regenerate one host through the proper early-boot procedure. |
| LDN1-17 | ADJUST | Low | RunSSH differs; blindly enabling it changes the authentication boundary. Explicitly choose Tailscale SSH versus OpenSSH and review tailnet policy. |
| LDN-18 | ADJUST | Info | Zero parsed lines does not prove broken parsing. Offline parser samples/metrics are appropriate; one failed login would not necessarily produce a ban. |
| LDN-19 | ADJUST | Info | Silence unwanted DHCP broadcasts before the log rule, preserving legitimate client traffic. Do not accept unsolicited DHCP merely to stop logging. |
| LDN1-20 | UNVERIFIED | Info | Reported transient container-status races require no fix without persistent functional impact. |
| OS-1 | ADJUST | **High** | Unsafe header trust, shell/actions and rootful socket confirmed. Localhost-only origin would break the **second connector on X96**; use native auth and topology-aware filtering. |
| OS-2 | ADJUST | Medium | Accept policies confirmed. INPUT-only rules miss DNAT-published containers; filter pre-DNAT/FORWARD and preserve USB, X96 GitOps/connector, monitoring and DNS paths. |
| OS-3 | ADJUST | Medium | Old unmanaged kernel confirmed. Build date is ~30 months old, not 18; exact unapplied CVEs were not established. Use maintained board-compatible updates, not blind remote flashing. |
| OS-4 | ADJUST | Medium | Volatile journal confirmed. `life_time=0x00` means **unknown**, not 0–10%; choose bounded persistence/off-host logging with a measured write budget. |
| OS-5 | ADJUST | Low | Replay/orphan cleanup indicates unclean shutdown, not established corruption. Arrange recoverable filesystem checking; unreliable early clock complicates time-based checks. |
| OS-6 | ADJUST | Low | Write-volume concern is valid; endurance is unreported. Attribute steady-state writes before moving databases to volatile storage and sacrificing history. |
| OS-7 | ADJUST | Low | Fix regulatory loading only if needed for standby reliability. `802-11-wireless.country` is not a valid generic NM property; use supported firmware/iw configuration. |
| OS-8 | ADJUST | Low | Forwarding cleanup is optional; passwordless sudo is an intentional admin design. The unrestricted additional keys are the more important trust issue. |
| OS-9 | ADJUST | Low | Preserve/check migrated AdGuard/ZeroClaw data before deletion. `.bak` files are not active Quadlets; present capacity does not justify urgent deletion. |
| OS-10 | **REJECT** | — | Active systemd-timesyncd maintains a saved clock file. A 1970 filesystem mount timestamp does not establish bogus time when network services start. |
| OS-11 | ADJUST | Info | Nonfatal standby-radio warnings without impact are observations; no driver workaround justified now. |
| OS-12 | ADJUST | Low | Correlated internet/tunnel failures suggest an underlying path issue, not a QUIC diagnosis. Correlate USB/WAN measurements before changing tunnel transport. |
| OS-13 | ADJUST | Info | X96 DNS/DHCP confirmed. Verify options on the actual DHCP server, rather than assuming the router still distributes DNS settings. |
| OS-14 | UNVERIFIED | Info | Reported memory health needs no change; summed hard limits exceeding RAM do not alone constitute a fault. |
| OS-15 | ADJUST | Info | Fix misplaced unit directive if applicable. Inactive auto-update is not necessarily wrong under GitOps; version tags are not immutable digests. |
| X96-1 | ADJUST | Medium | No APT periodic/origin configuration confirmed. Use **Origins-Pattern matching codename**, not the proposed origin:archive pair that mismatches `stable-security`. |
| X96-2 | ADJUST | Low | Root GitOps trust is real but intentional; GitHub branch controls remain unverified. Arbitrary root Ansible is not contained by a sudo wrapper, nor by moving root-readable secrets. |
| X96-3 | DONE | Low | Sunrise game WAN forwards re-enabled; DDNet `sv_register 1` + IPv6 sysctl. IPv4 listing confirmed on master1 (`x96` @ 84.226.17.204:8303). Residual IPv6 register log noise only. |
| X96-4 | DONE | Low | Cause was disabled Sunrise udp/30000 forward (not DNS). Forward restored; Luanti `server_announce=true` and logs `Announcing start to servers.luanti.org`. Dangerous .104 k8s WAN ports left disabled. |
| X96-5 | ADJUST | Low | Valid 0x05 endurance estimate confirms 40–50% used—not imminent failure. Reduce measured trace churn and monitor trend. |
| X96-6 | ADJUST | Low | Journal is volatile, but rsyslog/ramlog retain durable logs with weekly/four rotations. “Only ~2 days” is wrong; use Armbian’s persistent-journal mechanism deliberately. |
| X96-7 | ADJUST | Low | `commit=600,data=writeback` confirmed. Fsync’d writes differ from unsynced data; do not disable eMMC cache blindly or claim shutdown sync protects against power cuts. |
| X96-8 | CONFIRMED | Low | Live wmem_max is 1 MiB versus intended 4 MiB. Consolidate conflicting definitions and ensure the managed file sorts last. |
| X96-9 | ADJUST | Low | Configure private/PTR lookup explicitly. Pointing resolved at AdGuard while AdGuard uses resolved risks a DNS loop; reject that suggested “guard.” |
| X96-10 | ADJUST | Low | Keys-only confirmed. X11 cleanup reasonable; arbitrary AllowUsers can break certificate principals, and forwarding restrictions do not constrain unrestricted shell users. |
| X96-11 | UNVERIFIED | Low | Investigate the display’s supported mode if useful; disabling an intended display is not a default fix for harmless DRM noise. |
| X96-12 | ADJUST | Info | 100 Mbit operating link is credible; “unchangeable hardware ceiling” is not established solely by driver advertisement. |
| X96-13 | ADJUST | Info | Define connection/timeout counter denominators first. High timeout ratio alone does not justify reducing capacity or establish saturation. |
| X96-14 | UNVERIFIED | Info | Reported temperatures below throttle thresholds warrant monitoring, not cooling changes. |
| X96-15 | UNVERIFIED | Info | Missing PSI is a kernel-observability limitation, not an operational failure. |
| X96-16 | ADJUST | Info | A SHA fast-path can save CPU, but retain periodic full reconciliation so unchanged Git does not disable drift repair. |
| AYA-1 | UNVERIFIED | Medium | Reported disabled mitigations are credible; high overstates the demonstrated single-user threat. Remove only that karg; performance cost unmeasured. |
| AYA-2 | UNVERIFIED | High | Reported guessable sudo password plus LAN password SSH warrants priority action when reachable; change the password regardless of SSH-auth choice. |
| AYA-3 | UNVERIFIED | Medium | Reported plaintext all-interface GUI warrants loopback+tunnel or authenticated TLS; preserve synchronization ports. |
| AYA-4 | ADJUST | Medium | Use trusted-home versus untrusted Wi-Fi connection zones, not one permissive interface zone. Preserve 22000/UDP if Syncthing QUIC is used. |
| AYA-5 | UNVERIFIED | Medium | Disabled updater needs attention after space cleanup. Choose one supported update mechanism and account for custom-module rebuilds. |
| AYA-6 | UNVERIFIED | Medium | Portable-device theft risk is credible; login passwords do not protect an offline plaintext disk. Do not recommend risky in-place conversion at 94% usage. |
| AYA-7 | ADJUST | Low | Bazzite supports Secure Boot; “ublue ships unsigned” is wrong. Follow official enrollment/module-signing guidance, not blanket sbctl key replacement. |
| AYA-8 | UNVERIFIED | Medium | 94% deserves headroom, but 31 GiB free is not current ENOSPC. Remove genuinely unused games/runtimes, not arbitrary application data. |
| AYA-9 | UNVERIFIED | Low | One gamescope crash is not an ongoing medium incident. Preserve its backtrace before changing plugins or updating. |
| AYA-10 | ADJUST | Low | No retained scrub report does not prove never scrubbed. Do not assume an Arch-style scrub timer exists on Bazzite. |
| AYA-11 | UNVERIFIED | Info | One symptom-free IMU suspend warning does not justify disabling gyro functionality. |
| AYA-12 | UNVERIFIED | Info | Touch works; no change warranted. Unbinding alone would disable the touchscreen, not repair it. |
| AYA-13 | UNVERIFIED | Low | Establish which plugin feature actually fails before reinstalling/resetting profiles; unused backend errors can be harmless. |
| AYA-14 | ADJUST | Low | Bound/remove wait-online only after checking its dependents; “nothing needs it” is unsupported. |
| AYA-15 | ADJUST | Info | Feature unlock is not proof of active overclocking. Use the driver default for diagnosis rather than an unverified replacement bitmask. |
| AYA-16 | UNVERIFIED | Info | Cosmetic accounting errors alone do not justify KillUserProcesses/linger changes. |
| AYA-17 | REJECT | — | Historical crash loop already masked/resolved; not an active finding. |
| AYA-18 | ADJUST | Info | Optional forwarding hygiene; unrestricted shell access remains the boundary. Do not imply server-side agent-forwarding permission automatically forwards client agents. |
| AYA-19 | ADJUST | Info | Ignore while Bluetooth is intentionally off. Do not enable experimental features or weaken pairing policy from generic error codes. |
| AYA-20 | UNVERIFIED | Info | Module names do not prove disuse; check custom charging dependencies before removing anything. |
| AYA-21 | UNVERIFIED | Info | Reported transient early-userspace group errors need no manual group creation. |
| AYA-22 | UNVERIFIED | Info | No LVFS update does not establish no vendor update exists; board-specific vendor guidance is required before flashing. |
| AYA-23 | UNVERIFIED | Info | Reported battery/NVMe figures are healthy; historical unsafe-shutdown count alone requires no repair. |

## B. Systemic issues

- **Declarative intent is not effective state.** Atomic-incompatible package tasks, `state: present` third-party packages and unreconciled firewall generations create drift. Split Atomic package/config handling, assert prerequisites, and reconcile targeted roles rather than blindly replaying everything.
- **Configuration precedence is mishandled.** SSH is first-value-wins; journald/sysctl overrides are generally last-file-wins. Manage dedicated correctly ordered drop-ins and assert effective settings, including relevant `sshd -T -C` contexts.
- **Provisioning/migration artifacts lack lifecycle ownership.** London’s migration installed SSH overrides, an additional privileged account, management keys and guest tooling. Inventory these explicitly; retire only after establishing their intended recovery/provider role.
- **Ingress trust does not follow actual topology.** Cloudflare Access protects its edge, not a directly reachable LAN origin. Model both tunnel connectors, USB/NAT paths and Podman DNAT before applying firewall/authentication changes.
- **Retention policies confuse size, durability and recoverability.** Journal size is not a retention guarantee; prune is not forget; backup success is not restore proof. Define per-host log budgets and per-dataset backup retention, with monitored recovery exercises.
- **Patch policy is incomplete across platforms.** Specify package/image/kernel/reboot ownership separately for Alma, Atomic, Debian/Armbian and the custom OpenStick kernel.

## C. Important missed items/corrections

- **Bazzite default password:** corroborated through hash comparison without password-auth attempts or disclosure. Its sudo-capable account makes BZ-3 materially worse than “password authentication enabled.”
- **OpenStick AI-agent keys:** picoclaw/zeroclaw keys have no source/command restrictions in the passwordless-sudo user’s authorized_keys. Establish current callers and remove or narrow unnecessary access; do not assume those keys are harmless because SSH is keys-only.
- **London management access:** migration script identifies a SolusVM→vCenter migration; VGAuth activity contradicts “never used.” Root also carries a `claude-mgmt` key. Locking systemd-admin alone does not retire that separate access.
- **CoreDNS intent is ineffective:** `coredns-config.yaml.j2` creates a HelmChartConfig, while this installation uses the packaged Deployment. Its control-plane-only affinity plus required anti-affinity could not place two replicas on this single-server cluster anyway.
- **OpenStick metrics exposure:** cloudflared listens on `*:20241` without host filtering. Bind metrics to loopback unless a defined trusted collector needs access.
- **Backup “OK” is incomplete:** Backrest’s configured check is structure-only; no recovery exercise was demonstrated. Backrest UI has no hostPath mounts—do not claim its hooks directly provide host-filesystem access.
- **“Privileged gluetun required” is unproven:** evaluate whether NET_ADMIN plus the required TUN device suffices. Likewise, tagged images are not immutable digests, though version tags may satisfy current repository convention.
- **Do not infer update history from rollback age:** bazzite’s old rollback deployment does not establish seven months without patching. Staging without reboot is nevertheless not an applied update.

## D. Prioritized top-10 actions

1. **Close weak authentication paths.** **Repo:** `roles/ssh/tasks/main.yml` and handler: an early managed drop-in, password/keyboard-interactive auth off, root key/cert access retained, validated then reloaded. **Hosts:** change Bazzite/AYANEO weak passwords; inventory and retire unnecessary London/OpenStick privileged keys/accounts, including sudoers grants.
2. **Fix Dozzle’s origin trust boundary.** **Repo:** `roles/openstick/templates/quadlets/dozzle.container`, `tasks/uplink.yml`, tunnel configuration: native auth, shell/actions disabled unless explicitly needed, and DNAT-aware filtering. Keep the LAN origin usable by X96; preserve X96 GitOps, monitoring and bazzite USB recovery traffic.
3. **Enable actual X96 security updating.** **Repo:** `roles/x96/tasks/main.yml` plus APT templates: periodic list/update execution and `Origins-Pattern` matching `origin=Debian,label=Debian-Security,codename=trixie-security`; automatic reboot off. **Host:** apply pending security packages in a controlled window.
4. **Repair Listenarr’s broken URL.** **Repo:** Listenarr entry under `cloudflare/tunnels/`: change origin to 4545, regenerate its deployed configuration, and add a check that exercises the service path.
5. **Restore bazzite’s hardening safely.** **Repo:** fix Atomic-incompatible package handling before targeted reconciliation. **Host:** verify current labels/policy, transition SELinux to enforcing with recovery access and AVC monitoring. Remove only `mitigations=off` during a planned reboot; no quantified performance claim is justified.
6. **Prevent wrong-disk writes.** **Repo:** k3s role installs `k3s.service.d/10-storage.conf` with `[Unit] RequiresMountsFor=/var/mnt/data`. Keep `nofail` for host recovery; verify the actual mount, not merely directory existence. Do not use the V1 `override.conf` filename.
7. **Make DNS redundancy real.** **Repo:** replace the ineffective CoreDNS HelmChartConfig handling in `roles/kubernetes-control-plane/tasks/main.yml`; manage the actual Deployment with two suitably spread, worker-eligible replicas. Keep Blocky in service.
8. **Secure Backrest and order retention correctly.** **Repo:** `apps/backrest/`: enable supported auth/update indexer; fix backup `--host` first. Then review a PVC-only forget dry run grouped by **paths**, not ephemeral hosts; preserve each dataset and coordinate repository locks before forgetting/pruning.
9. **Repair durable observability.** **Repo:** proper late `[Journal]` drop-ins for bazzite/London; bounded persistence or off-host logs for OpenStick/X96, respecting Armbian ramlog. Do not justify flash writes using OpenStick’s unsupported wear estimate.
10. **Make maintenance recoverable and serialized.** **Repo:** remove unused kernel-ml installation, improve /boot cleanup and serialize London reboots through Ready recovery. **Hosts:** reclaim AYANEO’s unused storage, restore one updater, tighten roaming Wi-Fi/GUI exposure when reachable; defer bootloader, encryption and firmware operations until backups/recovery access are prepared.
