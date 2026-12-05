# AGENTS.md - Codebase Guide

## Project Overview
V2 K3s homelab: `bazzite` (SQLite control-plane + data-disk `local-path` PVCs) + 2 London agents (`local-path` at `/var/lib/rancher/k3s/storage`). GitOps CD via ArgoCD on branch `main`. IaC with Ansible + Pulumi/SOPS for Cloudflare (`infrastructure/cloudflare`). V1 was a 7-node / 4-region Longhorn+etcd mesh (retired).

## Repository Structure
- `apps/<app-name>/` - Kubernetes manifests (auto-deployed)
- `servers/ansible/` - Ansible playbooks/roles
- `cloudflare/` - Tunnel ingress YAML + GH Actions sync helpers; Workers sites (`blog/`, `resume/`, `r2-explorer/`)
- `infrastructure/cloudflare/` - Pulumi (zones/DNS/tunnels) + SOPS (`secrets.enc.env`: API token, home CIDR, alert/allow emails)
- `helm/` - Helm chart wrappers

## Commands

### Validate Kubernetes Manifests
```bash
kubectl apply --dry-run=client -f <file>
```

### Validate Ansible
```bash
cd servers/ansible
ansible-playbook --syntax-check -i hosts.ini site.yml
ansible-playbook --check -i hosts.ini site.yml      # dry-run
ansible-playbook -i hosts.ini site.yml -u root --private-key ~/.ssh/id_rsa_kubernetes
```

### Python (Cloudflare tunnel scripts)
```bash
cd cloudflare/tunnels
uv sync
uv run python update_config.py
uv run ruff check .          # linting
uv run ruff format .         # formatting
uv run mypy update_config.py # type checking
```

### Pulumi Cloudflare (account import)
```bash
cd infrastructure/cloudflare
./pulumi_preview.sh          # sops decrypt → pulumi preview (stack: homelab)
./pulumi_up.sh               # apply / re-import
# Edit secrets: sops --input-type dotenv --output-type dotenv secrets.enc.env
```

### Test Single Resource
```bash
# Kubernetes - apply to non-prod namespace first
kubectl apply -f <file> -n test-namespace

# Ansible - test single role
cd servers/ansible
ansible-playbook -i hosts.ini site.yml --tags <role-name> --check

# OpenStick (separate inventory; not a K3s node)
ansible-playbook --syntax-check -i hosts-openstick.ini openstick.yml
ansible-playbook -i hosts-openstick.ini openstick.yml --check
```

## Code Style Guidelines

### Kubernetes Manifests
- **File naming**: `<app-name>-<resource-type>.yml` (e.g., `n8n-deployment.yml`)
- **Extensions**: Primary `.yml`, acceptable `.yaml`
- **Labels**: `app.kubernetes.io/name: <app-name>` required
- **Images**: Specific tags ONLY (NO `latest`). Renovate monitors for updates
- **Resources**: Must include `requests` + `limits`
- **Probes**: `livenessProbe` + `readinessProbe` required
- **Affinity**: Pin stateful apps to `bazzite` (`nodeSelector` / hostname affinity). Do not reintroduce V1 geo labels (`europe`/`us`/`zurich`)
- **Pod affinity**: Use `app.kubernetes.io/part-of` for grouping
- **Strategy**: `type: Recreate` for stateful workloads
- **Storage**: `local-path` only (no Longhorn storage classes)

### Ansible
- **Inventory**: `hosts.ini` with `ansible_python_interpreter` per host
- **Roles**: roles under `roles/`, referenced in `site.yml`. `openstick` is the exception: `openstick.yml` + `hosts-openstick.ini` only
- **Variables**: Use `vars:` in playbooks, avoid inline Jinja2
- **Handlers**: Use `notify` + `handlers/main.yml`
- **Facts**: Use `ansible_facts` over `ansible_*` variables
- **Tags**: Tag all tasks for selective execution

### Python (Cloudflare)
- **Framework**: Pydantic models for configuration validation
- **Typing**: Full type annotations required (mypy strict)
- **Dependencies**: Use `uv` + `pyproject.toml` (NOT pip/requirements.txt)
- **HTTP**: Use `requests` library
- **Naming**: snake_case variables, CamelCase classes
- **Errors**: Use specific exceptions, log with emojis for visibility
- **Main**: Guard with `if __name__ == "__main__":`

### General Formatting
- **YAML**: 2-space indentation
- **Python**: Ruff for lint/format (follows Black style)
- **No trailing whitespace**
- **End files with newline**

## Naming Conventions

### Kubernetes
- Resources: lowercase with hyphens
- PVCs: `<app>-pvc.yml` or `<app>-pvcs.yml` (follow existing pattern)
- ConfigMaps: `<app>-configmap.yml`
- Secrets: Never in repo; use `secretKeyRef` + cluster secrets

### Services
- DNS: `<service>.<namespace>.svc.cluster.local:<port>`
- Hostnames: `<service>.bosscher.ch`

## Error Handling

### Kubernetes
- Health checks required (probes)
- Graceful shutdown handling
- Resource limits prevent OOM cascading

### Python
- Use `try/except` with specific exceptions
- Exit non-zero on failure (`sys.exit(1)`)
- Log actionable error messages
- Validate inputs with Pydantic (fail fast)

### Ansible
- Use `failed_when` for custom failure conditions
- Use `ignore_errors: true` sparingly (document why)
- Check mode aware (`check_mode: no` when needed)

## Security

### Critical Rules
- **NEVER** commit secrets (use cluster secrets or Sealed Secrets)
- **NEVER** use `latest` image tags
- **NEVER** modify `apps/` without expecting immediate ArgoCD deployment
- SSH access: Tailscale + approved WAN fallback IPs (enforced by nftables; sshd listens on `0.0.0.0`)
- Firewall: nftables via Ansible (`firewall_enable: true`, `inet homelab` table on nodes)

### Secrets Handling
- Kubernetes: Use `secretKeyRef` referencing cluster secrets
- Python: Environment variables (never hardcoded)
- Ansible: `ansible-vault` or cluster-managed

📝 If You Expose Services via NodePort/MetalLB
Add explicit rules in the forward chain before the final drop:
# Example: Allow NodePort range from internet
iifname "eth0" tcp dport 30000-32767 accept comment "NodePorts"

## Common Patterns

### Adding New App
1. Create `apps/<app-name>/` with deployment, service, PVC
2. Add homepage entry: `apps/homepage/homepage-config.yml`
3. Add DNS route: `cloudflare/tunnels/config.yml` (cluster) or `config-openstick.yml` (OpenStick/X96; both run a connector, so use LAN addresses, never `localhost`)
4. Add health check: `apps/gatus/gatus-configmap.yml`
5. ArgoCD auto-deploys

### Cloudflare Worker site
1. Put static assets + `wrangler.toml` under `cloudflare/<name>/` with `custom_domain = true` routes
2. Add `.github/workflows/deploy-<name>.yml` (same secrets/environment as `deploy-blog.yml`)
3. Keep Worker custom-domain DNS out of Pulumi `dns.py`
4. If the hostname would otherwise fall under `*.bosscher.ch` Access login, add an exact-host Allow Everyone app (or extend the public apex app)

### PVC Patterns
- Pattern A: `<app>-pvc.yml` (6 apps)
- Pattern B: `<app>-pvcs.yml` (19 apps)
- Follow the existing pattern for the app

### V2 Placement
- Stateful apps: keep scheduling on `bazzite` unless the manifest says otherwise
- Stateless: London agents OK
- Latency-insensitive stateful apps (bookmarks, dashboards, background pollers) may run on London with a single-replica pin: `k3s-london-1` or `k3s-london-2`. Never split a multi-pod app (app + db) across nodes; its local-path volumes are node-bound.
- Never move the download chain (`audiobookshelf`, `listenarr`, `nzbget`, `qbittorrent`, `questarr`, `rdt-client`, `shelfarr`, `calibre-web`, `bookshelf`, `prowlarr`) or playback-path apps (`aiostreams`): they mount `/mnt/data/downloads` on bazzite or add latency the user feels.
- Storage: `local-path` on every node. Bazzite data disk is `/var/mnt/data/local-path` (same directory as `/mnt/data/local-path`). London uses `/var/lib/rancher/k3s/storage`, created by Ansible. Restic mounts that k3s path on every node; on bazzite Ansible symlinks it to the data disk. The X96 (not a K3s node) backs up its own state to B2 the same way, from Ansible (`servers/ansible/roles/x96/tasks/backup.yml`).
- Tunnels: single cluster Cloudflare tunnel (`cloudflare/tunnels/config.yml`); GH Actions syncs DNS/config. `cloudflared` runs 2 replicas, one preferred on `bazzite` and one on a London node (required hostname anti-affinity, `maxSurge: 0`), so London apps keep ingress when the home uplink drops.

## Testing Philosophy
- Runtime health = primary test (probes + Gatus monitoring)
- ArgoCD SelfHeal auto-corrects drift
- No unit tests; cluster is the test environment
- Always validate with dry-run before applying

## Anti-Patterns
- Breaking changes to 24/7 apps
- Committing `.venv/`, `__pycache__/`, `.mypy_cache/`
- Modifying existing PVC specs (immutable fields)
- Hardcoding IPs or credentials
- Using `sudo` in Ansible tasks (use `become: true`)

## Gotchas
- ArgoCD auto-deploys on ANY push to `apps/`
- Always bump the OpenClaw image version in `.github/workflows/build-openclaw.yml` and `apps/openclaw/openclaw-deployment.yml` when editing `openclaw/Dockerfile`.
- No CI testing - manual validation only
- Production homelab - minimal changes only
- Renovate creates PRs immediately (no auto-merge)
- SSH only via Tailscale (no public SSH)
- Ansible fact caching: 1 hour timeout
