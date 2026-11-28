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
|   |-- argocd.json
|   |-- cert-manager.json
|   |-- databases.json            (generated)
|   |-- logs.json                 (generated)
|   |-- qbittorrent.json
|   |-- uptime-kuma.json
|   `-- workload-reliability.json
|-- Infra/
|   |-- hardware-thermals.json    (generated)
|   |-- homelab-overview.json     (generated)
|   |-- network-edge.json         (generated)
|   |-- prometheus-health.json    (generated, "Monitoring Stack")
|   |-- proxmox.json
|   |-- rpi3.json
|   `-- ssd-health.json           (generated)
|-- Storage/
|   |-- longhorn-monitoring.json
|   `-- storage-backups.json      (generated)
`-- .scripts/
    |-- build-dashboards.mjs
    `-- lib.mjs
```

## Dashboard Categories

### Homelab dashboards (generated)

All link to each other from the dashboard header.

- `Infra/homelab-overview.json` - start here: firing alerts, a per-host table
  (CPU, memory, disk, hottest sensor, SSD wear, uptime, pods, Talos version),
  Argo CD, Longhorn, Uptime Kuma, certificate expiry and per-namespace usage.
- `Infra/hardware-thermals.json` - every temperature sensor against its own
  max/critical limit, SSD temperature against the drive's rated limit, CPU
  clocks and thermal throttling, hermes' AC adapter and battery, reboots and
  unclean power losses, NIC speed and flaps, pressure stalls, and the Pi.
- `Infra/ssd-health.json` - per-disk identity, SMART status, endurance used,
  host writes per day, temperature, error counters, SATA attributes against
  their thresholds, the SATA and NVMe self-test logs (a short test runs
  weekly), time since the last test, and report age.
- `Storage/storage-backups.json` - Longhorn volumes and disks, PVC space and
  inodes, NFS traffic to TrueNAS, CronJob last success, Velero and
  CloudNativePG backups.
- `Infra/network-edge.json` - Traefik requests, errors and latency per
  backend, the Cloudflare tunnel, and CoreDNS.
- `Applications/databases.json` - CloudNativePG clusters: size, connections,
  throughput, cache hit ratio, long transactions, transaction ID age, WAL and
  checkpoints.
- `Applications/logs.json` - pod logs from Loki: volume and bytes by
  namespace, noisiest pods, error lines by namespace and pod, and searchable
  log views filtered by namespace, app and text.
- `Infra/prometheus-health.json` - the monitoring itself: alert delivery,
  Robusta, Prometheus memory, series, retention and rule failures, targets
  down, and the Loki/Alloy log pipeline.

### Other dashboards

- `Applications/argocd.json`, `cert-manager.json`, `qbittorrent.json`,
  `uptime-kuma.json` - application dashboards.
- `Applications/workload-reliability.json` - waiting reasons, restarts, OOM,
  CPU throttling and replica shortfalls.
- `Infra/proxmox.json`, `Infra/rpi3.json` - Proxmox host and Raspberry Pi.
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

The eight generated dashboards are written by `.scripts/build-dashboards.mjs`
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
log panels), and Velero once it is installed.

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
