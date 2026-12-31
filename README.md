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

Folders follow the layers of the cluster. Overview sits at the top level as the
place to start.

```text
.
|-- homelab-overview.json         (generated, "Overview")
|-- Hardware/
|   |-- hardware-thermals.json    (generated, "Hardware")
|   |-- ssd-health.json           (generated)
|   |-- talos-system.json         (generated)
|   |-- proxmox.json
|   `-- rpi3.json
|-- Storage/
|   |-- storage-backups.json      (generated)
|   |-- databases.json            (generated)
|   `-- longhorn-monitoring.json
|-- Network/
|   |-- network-edge.json         (generated)
|   |-- internet-speed.json       (generated)
|   `-- cert-manager.json
|-- Applications/
|   |-- applications.json         (generated)
|   |-- logs.json                 (generated)
|   |-- right-sizing.json         (generated)
|   |-- argocd.json
|   `-- qbittorrent.json
|-- Monitoring/
|   |-- prometheus-health.json    (generated, "Monitoring Stack")
|   `-- uptime-kuma.json
`-- .scripts/
    |-- build-dashboards.mjs
    `-- lib.mjs
```

The kube-prometheus-stack dashboards (API server, kubelet, compute resources,
node exporter and so on) are provisioned by the chart into a separate
"Kubernetes" folder and are not part of this repository.

## Dashboard Categories

### Homelab dashboards (generated)

Each answers one question and links to the others from its header.

| Dashboard | Question it answers |
|---|---|
| `homelab-overview.json` | Is anything wrong right now? Status counts, firing alerts, a per-host table (CPU, memory, disk, hottest sensor, SSD wear, link speed, uptime, OS) and host trends. |
| `Hardware/hardware-thermals.json` | Are the machines healthy? Temperatures against each sensor's limits, SSD temperature, throttling, mains power and battery, unclean power losses, link speed, throughput, link drops, pressure stalls, the Raspberry Pi. |
| `Hardware/ssd-health.json` | Are the disks wearing out or erroring? Endurance, writes per day, temperature, error counters, SATA attributes, SATA and NVMe self-test logs. |
| `Hardware/talos-system.json` | What is the OS layer doing? Talos service logs (kubelet, etcd, containerd, machined) and kernel messages per node: volume, errors, disk errors and hung tasks, etcd warnings, and searchable logs. |
| `Storage/storage-backups.json` | Is storage healthy and backed up? Longhorn volumes and disks, days until full, PVC space and growth, who is writing, NFS to TrueNAS, CronJob success, volume backups to the NAS. |
| `Storage/databases.json` | CloudNativePG clusters: size, connections, throughput, cache, long transactions, WAL. |
| `Network/network-edge.json` | Is the way in working? Traefik totals, the Cloudflare tunnel, CoreDNS, and certificate expiry for cert-manager and Uptime Kuma endpoints. |
| `Network/internet-speed.json` | Is the internet connection as fast as it should be? Speedtest Tracker download, upload, latency, jitter, failed tests, and averages per test server. |
| `Applications/applications.json` | Are my apps up, fast and stable? Uptime Kuma status, uptime and response time per service, services with downtime, Traefik requests/errors/latency per app, pods with problems, restarts, memory headroom, CPU throttling, and containers under CPU, memory or disk pressure. |
| `Applications/logs.json` | Pod log volume, noisy pods, error lines, and a searchable log view (Loki). |
| `Applications/right-sizing.json` | Are requests and limits set sensibly? CPU and memory reserved vs used per node, containers near their memory limit or with no requests, and a suggested request and limit per workload from 7, 14 or 30 days of usage (replaces the weekly KRR report). |
| `Monitoring/prometheus-health.json` | Is the monitoring working? Alert delivery, alert history, Prometheus health and retention, Loki/Alloy. |

### Other dashboards

- `Hardware/proxmox.json`, `Hardware/rpi3.json` - Proxmox host and Raspberry Pi detail.
- `Storage/longhorn-monitoring.json` - Longhorn detail (Grafana v2 schema).
- `Network/cert-manager.json` - certificate detail.
- `Applications/argocd.json`, `Applications/qbittorrent.json` - application detail.
- `Monitoring/uptime-kuma.json` - uptime, latency and certificates from Uptime Kuma.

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

The generated dashboards are written by `.scripts/build-dashboards.mjs`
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
log panels), Speedtest Tracker (Internet Speed), and Vector with Talos log
shipping (Talos System).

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
