# Grafana Dashboards

Curated Grafana dashboards for Kubernetes, application, and homelab
infrastructure observability.

This repository stores dashboard JSON files in Git so they can be reviewed,
versioned, reused, and synchronized with Grafana through Git Sync or other
dashboard provisioning workflows.

## About

The dashboards in this repository cover a self-hosted Kubernetes environment
with supporting platform services, application monitoring, and server-level
infrastructure visibility.

The repository is intentionally focused on dashboards only. Kubernetes
manifests, Helm charts, secrets, application configuration, and infrastructure
deployment logic are kept outside this repository.

## Contents

```text
.
|-- Applications/
|   |-- applications.json         (generated)
|   |-- argocd.json
|   |-- cert-manager.json
|   |-- databases.json            (generated)
|   |-- logs.json                 (generated)
|   |-- qbittorrent.json
|   `-- uptime-kuma.json
|-- Infra/
|   |-- hardware-thermals.json    (generated, "Hardware")
|   |-- homelab-overview.json     (generated)
|   |-- network-edge.json         (generated)
|   |-- prometheus-health.json    (generated, "Monitoring Stack")
|   |-- proxmox.json
|   |-- rpi3.json
|   |-- ssd-health.json           (generated)
|   `-- talos-system.json         (generated)
|-- Storage/
|   |-- longhorn-monitoring.json
|   `-- storage-backups.json      (generated)
`-- .scripts/
    |-- build-dashboards.mjs
    `-- lib.mjs
```

## Dashboard Categories

### Homelab dashboards (generated)

Each answers one question and links to the others from its header.

| Dashboard | Question it answers |
|---|---|
| `Infra/homelab-overview.json` | Is anything wrong right now? Status counts, firing alerts, a per-host table (CPU, memory, disk, hottest sensor, SSD wear, link speed, uptime, OS) and host trends. |
| `Applications/applications.json` | Are my apps up, fast and stable? Uptime Kuma status, uptime and response time per service, services with downtime, Traefik requests/errors/latency per app, pods with problems, restarts, memory headroom, CPU throttling. |
| `Infra/hardware-thermals.json` | Are the machines healthy? Temperatures against each sensor's limits, SSD temperature, throttling, mains power and battery, unclean power losses, link speed, throughput, link drops, pressure stalls, the Raspberry Pi. |
| `Infra/ssd-health.json` | Are the disks wearing out or erroring? Endurance, writes per day, temperature, error counters, SATA attributes, SATA and NVMe self-test logs. |
| `Storage/storage-backups.json` | Is storage healthy and backed up? Longhorn volumes and disks, days until full, PVC space and growth, NFS to TrueNAS, CronJob success, Velero. |
| `Infra/network-edge.json` | Is the way in working? Traefik totals, the Cloudflare tunnel, CoreDNS, and certificate expiry for cert-manager and Uptime Kuma endpoints. |
| `Applications/databases.json` | CloudNativePG clusters: size, connections, throughput, cache, long transactions, WAL. |
| `Applications/logs.json` | Pod log volume, noisy pods, error lines, and a searchable log view (Loki). |
| `Infra/talos-system.json` | What is the OS layer doing? Talos service logs (kubelet, etcd, containerd, machined) and kernel messages per node: volume, errors, disk errors and hung tasks, etcd warnings, and searchable logs. |
| `Infra/prometheus-health.json` | Is the monitoring working? Alert delivery, alert history, Prometheus health and retention, Loki/Alloy. |

### Other dashboards

- `Applications/argocd.json`, `cert-manager.json`, `qbittorrent.json`,
  `uptime-kuma.json` - application detail dashboards.
- `Infra/proxmox.json`, `Infra/rpi3.json` - Proxmox host and Raspberry Pi detail.
- `Storage/longhorn-monitoring.json` - Longhorn detail (Grafana v2 schema).

## Expected Datasources

These dashboards are designed around a Grafana observability stack that uses
Prometheus-compatible metrics. Some dashboards may also assume exporter-specific
metrics from services such as Proxmox, qBittorrent, node exporters, or
application-specific exporters.

Datasource UIDs are preserved from the source dashboards. When importing into a
different Grafana instance, datasource mappings may need to be adjusted.

## Usage

The folder structure is suitable for Grafana Git Sync:

- top-level directories represent dashboard groups
- JSON files represent individual dashboards
- dashboard UIDs should remain stable across updates

The same files can also be imported manually through the Grafana UI or adapted
for ConfigMap-based dashboard provisioning.

## Maintenance

### Generated dashboards

The ten generated dashboards are written by `.scripts/build-dashboards.mjs`
(helpers in `.scripts/lib.mjs`). Edit the script, then regenerate:

```powershell
node .scripts/build-dashboards.mjs
```

Do not edit the generated JSON by hand or save changes over it from the
Grafana UI; the next build overwrites them.

Conventions:

- Host panels convert node-exporter's `instance` (IP:port) to the host name
  with `node_uname_info`, and map SMART and Kubernetes `node` labels onto the
  same `nodename` key, so every panel names hosts the same way.
- apollo is a Proxmox VM; disk-wear and write-budget panels exclude it.
- Datasource UID defaults to `prometheus`. UIDs are stable.
- "No data" means the metric is not collected, not that things are healthy.

Some panels depend on scrape targets added in homelab-ops: Traefik,
cloudflared, CloudNativePG, Loki and Alloy (Network & Edge, Databases and the
log panels), Vector with Talos log shipping (Talos System), and Velero once it
is installed.

Dashboard changes should be made through pull requests. When updating:

- keep dashboard UIDs stable unless replacing a dashboard intentionally
- avoid committing secrets, credentials, tokens, or private URLs
- keep datasource references consistent across dashboards
- validate JSON before merging

## Validation

All dashboard files should remain valid JSON. A simple validation pass can be
run with:

```powershell
Get-ChildItem -Recurse -Filter *.json | ForEach-Object {
  Get-Content $_.FullName -Raw | ConvertFrom-Json | Out-Null
  Write-Host "valid $($_.FullName)"
}
```
