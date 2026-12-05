# ANSIBLE ROLES

K3s node roles, plus `openstick` which is applied only from `../openstick.yml`.

## STRUCTURE
```
roles/
├── SHARED (all nodes)           │ CONTROL PLANE ONLY        │ AGENT ONLY
│   ansible-user                 │   k3s-common              │   k3s-common
│   security_updates             │   kubernetes-control-plane│   kubernetes-agent
│   system-hardening             │   etcd-io-priority        │
│   dotfiles, tools, k9s         └───────────────────────────┘
│   iscsid (retired; Longhorn gone)
│   optimizations, network-optimizations
│   tailscale, kubecolor
│   zswap (compressed cache + disk swap)
│   ssh (hardening; access limited by firewall)
│   crowdsec, k3s-oom-protection
│   k3s-install, firewall
│
│   openstick (separate playbook, NOT in site.yml)
```

## WHERE TO LOOK
| Task | Location |
|------|----------|
| Add new role | Create `roles/<name>/tasks/main.yml` |
| Role execution order | `../site.yml` (3 plays: all→control-plane→agent) |
| OpenStick (Debian, not K3s) | `../openstick.yml` with `../hosts-openstick.ini`. Never add that host to `hosts.ini` |
| X96 Max+ (Armbian, not K3s) | `../x96.yml` with `../hosts-x96.ini` |
| OpenStick/X96 containers | `openstick/templates/quadlets/`, `x96/templates/quadlets/`: one file per unit, applied by the shared `quadlets` role. Add a file to deploy a service, delete it to stop and remove it. Pin image tags (Renovate `quadlet` manager); a fork that only has branch tags is pinned `tag@sha256:` |
| OpenStick/X96 GitOps | `homelab-gitops.timer` on the X96 hourly runs `x96.yml` + `openstick.yml --tags gitops` from `main` (`../hosts-gitops.ini`). Only `gitops`-tagged tasks run unattended; SSH, firewall and packages stay manual. Telegram on change/failure, heartbeat to the OpenStick Gatus. Install/update the runner from the laptop: `x96.yml --tags x96_gitops` (needs `TELEGRAM_BOT_TOKEN`, `GITOPS_GATUS_TOKEN` in `secrets.enc.env`) |
| X96 backups | `x96/tasks/backup.yml`: `x96-backup.timer` runs restic nightly → Backblaze B2. Paths, excludes and retention are `x96_backup_*` in `x96/defaults/main.yml`. Credentials: `x96/tasks/backup-secrets.yml` writes `/etc/x96/backup.env` from `X96_B2_ACCOUNT_ID`, `X96_B2_ACCOUNT_KEY`, `X96_RESTIC_PASSWORD` and the optional `X96_BACKUP_GATUS_TOKEN` in `secrets.enc.env` (laptop only, needs sops: `x96.yml --tags x96_backup_secrets`); nothing runs before that file exists. Telegram on failure; heartbeat to the OpenStick Gatus endpoint `maintenance_x96-backup` (config on the stick) |
| Handler definitions | `roles/<name>/handlers/main.yml` (9 roles have handlers) |
| K3s config templates | `kubernetes-{control-plane,agent}/templates/config.yaml.j2` |
| Kubelet settings | `k3s-common/tasks/main.yml` (swap, resources, GC) |

## CONVENTIONS

### Role Structure
- **Minimal**: `tasks/main.yml` only (most roles)
- **With handlers**: Add `handlers/main.yml` for service restarts
- **With templates**: Add `templates/*.j2` (k8s roles)
- **With defaults**: Add `defaults/main.yml` (dotfiles, openstick)

### Task Patterns
```yaml
# Idempotent check → conditional action
- name: Check if X exists
  ansible.builtin.stat:
    path: /path/to/file
  register: x_exists
- name: Do action
  when: not x_exists.stat.exists

# Service config with handler notification
- name: Configure service
  ansible.builtin.copy:
    dest: /etc/service.conf
  notify: restart service

# Feature toggle with default
  when: feature_enable | default(true)
```

### Tags
Roles use descriptive tags: `[security, updates]`, `[ssh]`, `[zswap]`, `[etcd_firewall]`
