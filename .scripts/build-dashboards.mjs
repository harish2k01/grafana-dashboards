// Generates the homelab dashboards from code so every panel shares the same
// conventions (datasource variable, host naming, thresholds, links).
//
//   node .scripts/build-dashboards.mjs
//
// Host panels use node_uname_info to turn node-exporter's IP:port instance into
// the host name ("nodename"), and label_replace to map SMART/Kubernetes "node"
// labels onto the same key.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  T, UNAME, unameFor, asNodename, SATA_WEAR, WEAR_USED, target as q, stat, ts, bargauge, table,
  mergeTransforms, colOverride, colorCell, colorText, row, text, variable, dashboard, REBOOT_ANNOTATION,
  logs, LOKI, LOKI_VAR,
} from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NODE_VAR = variable('node', 'Host', 'label_values(node_uname_info, nodename)');
const PHYS = 'nodename!~"apollo"'; // apollo is a VM; its disk lives on Proxmox
const DISKS = 'device=~"sda|nvme0n1"';
const firing = (sev) => `count(ALERTS{alertstate="firing",severity="${sev}",alertname!~"Watchdog|InfoInhibitor"}) or vector(0)`;
const host = (expr) => `${expr} * ${UNAME}`;
const hostSel = (expr) => `${expr} * ${unameFor()}`;

// ---------------------------------------------------------------- Overview
const overview = dashboard({
  uid: 'homelab-overview',
  title: 'Homelab / Overview',
  description: 'Start here: what is firing, how each host is doing, and whether storage, GitOps, certificates and backups are healthy.',
  tags: ['operations'],
  vars: [variable('namespace', 'Namespace', 'label_values(kube_pod_info, namespace)')],
  annotations: [REBOOT_ANNOTATION],
  panels: [
    row('Right now'),
    stat('Critical alerts', [q(firing('critical'))], { thresholds: T.zeroGood, colorMode: 'background', desc: 'Firing critical alerts. They go to Discord through Robusta.' }),
    stat('Warning alerts', [q(firing('warning'))], { thresholds: T.zeroGoodWarn, colorMode: 'background' }),
    stat('Nodes not ready', [q('sum(kube_node_status_condition{condition="Ready",status="true"} == bool 0) or vector(0)')], { thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Pods not running', [q('sum(kube_pod_status_phase{phase=~"Pending|Failed|Unknown"}) or vector(0)')], { thresholds: T.zeroGoodWarn }),
    stat('Targets down', [q('count(up == 0) or vector(0)')], { thresholds: T.zeroGoodWarn, desc: 'Scrape targets Prometheus cannot reach.' }),
    stat('Uptime Kuma down', [q('count(monitor_status == 0) or vector(0)')], { thresholds: T.zeroGood, desc: 'Uptime Kuma monitors currently down.' }),
    stat('Argo CD apps unhealthy', [q('count(argocd_app_info{health_status!="Healthy"}) or vector(0)')], { thresholds: T.zeroGoodWarn }),
    stat('Argo CD apps out of sync', [q('count(argocd_app_info{sync_status!="Synced"}) or vector(0)')], { thresholds: T.zeroGoodWarn }),
    stat('Longhorn volumes unhealthy', [q('count(longhorn_volume_robustness{state!="healthy"} == 1) or vector(0)')], { thresholds: T.zeroGood }),
    stat('Soonest certificate expiry', [q('min(certmanager_certificate_expiration_timestamp_seconds - time())')], { unit: 'dtdurations', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 7 * 86400 }, { color: 'green', value: 21 * 86400 }] } }),
    stat('Hottest sensor', [q('max(node_hwmon_temp_celsius{instance!="rpi3"})')], { unit: 'celsius', thresholds: T.temp }),
    stat('Most worn SSD', [q(`max(${WEAR_USED})`)], { unit: 'percent', thresholds: T.wear, desc: 'Highest endurance used across physical SSDs (NVMe percentage used, or 100 minus the SATA vendor wear value).' }),
    table('Firing alerts', [q('ALERTS{alertstate="firing",alertname!~"Watchdog|InfoInhibitor"}')], {
      h: 8,
      transformations: [
        { id: 'filterFieldsByName', options: { include: { names: ['alertname', 'severity', 'namespace', 'node', 'pod', 'container', 'instance', 'cronjob', 'monitor_name', 'device'] } } },
        { id: 'organize', options: { renameByName: { alertname: 'Alert', severity: 'Severity', namespace: 'Namespace', node: 'Node', pod: 'Pod', container: 'Container', instance: 'Instance', cronjob: 'CronJob', monitor_name: 'Monitor', device: 'Device' }, indexByName: { alertname: 0, severity: 1, namespace: 2, node: 3, pod: 4 } } },
      ],
      overrides: [colOverride('Severity', { 'custom.cellOptions': colorText, mappings: [{ type: 'value', options: { critical: { color: 'red', index: 0 }, warning: { color: 'orange', index: 1 }, info: { color: 'blue', index: 2 } } }] })],
      sortBy: [{ displayName: 'Severity', desc: false }],
      noValue: 'Nothing firing',
    }),
    row('Hosts'),
    table('Hosts', [
      q(`max by (nodename) (100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m]))) * ${UNAME})`),
      q(`max by (nodename) (100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * ${UNAME})`),
      q(`max by (nodename) (100 * (1 - node_filesystem_avail_bytes{mountpoint=~"/|/var",fstype=~"xfs|ext4"} / node_filesystem_size_bytes{mountpoint=~"/|/var",fstype=~"xfs|ext4"}) * ${UNAME})`),
      q(`max by (nodename) (node_hwmon_temp_celsius * ${UNAME})`),
      q(`max by (nodename) (${asNodename(WEAR_USED)})`),
      q(`max by (nodename) ((time() - node_boot_time_seconds) * ${UNAME})`),
      q(`count by (nodename) (${asNodename('kube_pod_info{node!=""}')})`),
      q(`max by (nodename, os_image) (${asNodename('kube_node_info')})`),
      q(`max by (nodename) (node_network_speed_bytes{device=~"eno1|eth0",instance!="rpi3"} * 8 * ${UNAME}) > 0`),
    ], {
      h: 7,
      transformations: mergeTransforms(
        { nodename: 'Host', 'Value #A': 'CPU', 'Value #B': 'Memory', 'Value #C': 'Disk (/var)', 'Value #D': 'Hottest', 'Value #E': 'SSD wear', 'Value #F': 'Uptime', 'Value #G': 'Pods', os_image: 'OS', 'Value #I': 'Link' },
        { hide: ['Value #H'] },
      ),
      overrides: [
        ...['CPU', 'Memory', 'Disk (/var)'].map((c) => colOverride(c, { unit: 'percent', decimals: 0, thresholds: T.pct, 'custom.cellOptions': { type: 'gauge', mode: 'basic', valueDisplayMode: 'text' }, min: 0, max: 100 })),
        colOverride('Hottest', { unit: 'celsius', thresholds: T.temp, 'custom.cellOptions': colorText }),
        colOverride('SSD wear', { unit: 'percent', thresholds: T.wear, 'custom.cellOptions': colorText }),
        colOverride('Uptime', { unit: 'dtdurations' }),
        colOverride('Link', { unit: 'bps', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'green', value: 1e9 }] }, 'custom.cellOptions': colorText }),
      ],
    }),
    ts('CPU used', [q(`100 * (1 - avg by (nodename) (rate(node_cpu_seconds_total{mode="idle"}[$__rate_interval]) * ${UNAME}))`, '{{nodename}}')], { unit: 'percent', min: 0, max: 100, w: 8 }),
    ts('Memory used', [q(`100 * (1 - max by (nodename) (node_memory_MemAvailable_bytes * ${UNAME}) / max by (nodename) (node_memory_MemTotal_bytes * ${UNAME}))`, '{{nodename}}')], { unit: 'percent', min: 0, max: 100, w: 8 }),
    ts('Network in/out', [
      q(`sum by (nodename) (rate(node_network_receive_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${UNAME}) * 8`, '{{nodename}} in'),
      q(`-sum by (nodename) (rate(node_network_transmit_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${UNAME}) * 8`, '{{nodename}} out'),
    ], { unit: 'bps', w: 8, desc: 'Outbound is drawn below zero.' }),
    row('Workloads (namespace filter applies)'),
    ts('CPU by namespace', [q('sum by (namespace) (rate(container_cpu_usage_seconds_total{namespace=~"$namespace",container!="",container!="POD"}[$__rate_interval]))', '{{namespace}}')], { unit: 'short', stack: true, fill: 30, legend: 'list', calcs: [] }),
    ts('Memory by namespace', [q('sum by (namespace) (container_memory_working_set_bytes{namespace=~"$namespace",container!="",container!="POD"})', '{{namespace}}')], { unit: 'bytes', stack: true, fill: 30, legend: 'list', calcs: [] }),
    bargauge('Restarts in range, top 10', [q('topk(10, sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total{namespace=~"$namespace"}[$__range]))) > 0', '{{namespace}}/{{pod}}')], { thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 3 }, { color: 'red', value: 10 }] }, noValue: 'No restarts', decimals: 0 }),
    bargauge('PVC used, top 10', [q('topk(10, 100 * kubelet_volume_stats_used_bytes{namespace=~"$namespace"} / kubelet_volume_stats_capacity_bytes{namespace=~"$namespace"})', '{{namespace}}/{{persistentvolumeclaim}}')], { unit: 'percent', min: 0, max: 100, thresholds: T.pct }),
    bargauge('Memory vs limit, top 10', [q('topk(10, 100 * max by (namespace, pod, container) (container_memory_working_set_bytes{namespace=~"$namespace",container!="",container!="POD"}) / max by (namespace, pod, container) (kube_pod_container_resource_limits{namespace=~"$namespace",resource="memory"}))', '{{namespace}}/{{pod}} {{container}}')], { unit: 'percent', min: 0, max: 100, thresholds: T.pct, desc: 'Containers closest to being OOM-killed.' }),
  ],
});

// ------------------------------------------------------ Hardware & Thermals
const hardware = dashboard({
  uid: 'hardware-thermals',
  title: 'Homelab / Hardware & Thermals',
  description: 'Temperatures against each sensor’s own limits, CPU throttling, power and battery, reboots, network links and pressure stalls for every host.',
  tags: ['hardware'],
  vars: [NODE_VAR],
  annotations: [REBOOT_ANNOTATION],
  time: 'now-24h',
  panels: [
    row('Temperatures'),
    stat('Hottest sensor per host', [q(`max by (nodename) (${hostSel('node_hwmon_temp_celsius')})`, '{{nodename}}')], { unit: 'celsius', thresholds: T.temp, w: 12, h: 5, colorMode: 'background' }),
    stat('SSD temperature', [q(`max by (nodename) (${asNodename('smartctl_device_temperature{temperature_type="current",node=~"$node"}')})`, '{{nodename}}')], { unit: 'celsius', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 50 }, { color: 'red', value: 55 }] }, w: 12, h: 5, colorMode: 'background', desc: 'hermes’ SSD is rated to 55 °C.' }),
    ts('All temperature sensors', [q(`node_hwmon_temp_celsius * on (instance, chip) group_left (chip_name) max by (instance, chip, chip_name) (node_hwmon_chip_names) * ${unameFor()}`, '{{nodename}} {{chip_name}} {{sensor}}')], { unit: 'celsius', w: 16, h: 9, legend: 'table', calcs: ['lastNotNull', 'max'] }),
    table('Sensors against their limits', [
      q(`max by (nodename, chip_name, sensor) (node_hwmon_temp_celsius * on (instance, chip) group_left (chip_name) max by (instance, chip, chip_name) (node_hwmon_chip_names) * ${unameFor()})`),
      q(`max by (nodename, chip_name, sensor) (node_hwmon_temp_max_celsius * on (instance, chip) group_left (chip_name) max by (instance, chip, chip_name) (node_hwmon_chip_names) * ${unameFor()})`),
      q(`max by (nodename, chip_name, sensor) (node_hwmon_temp_crit_celsius * on (instance, chip) group_left (chip_name) max by (instance, chip, chip_name) (node_hwmon_chip_names) * ${unameFor()})`),
    ], {
      w: 8, h: 9,
      transformations: mergeTransforms({ nodename: 'Host', chip_name: 'Chip', sensor: 'Sensor', 'Value #A': 'Now', 'Value #B': 'Max', 'Value #C': 'Critical' }),
      overrides: [colOverride('Now', { unit: 'celsius', thresholds: T.temp, 'custom.cellOptions': colorText }), colOverride('Max', { unit: 'celsius' }), colOverride('Critical', { unit: 'celsius' })],
    }),
    ts('SSD temperature history', [
      q(`max by (nodename) (${asNodename('smartctl_device_temperature{temperature_type="current",node=~"$node"}')})`, '{{nodename}}'),
      q(`max by (nodename) (${asNodename('smartctl_extended_value{section="temperature",field="op_limit_max",node=~"$node"}')})`, '{{nodename}} rated limit'),
    ], { unit: 'celsius', w: 12, overrides: [{ matcher: { id: 'byRegexp', options: '.*rated limit' }, properties: [{ id: 'custom.lineStyle', value: { fill: 'dash', dash: [10, 10] } }, { id: 'custom.fillOpacity', value: 0 }] }] }),
    ts('Thermal zones', [q(`node_thermal_zone_temp * ${unameFor()}`, '{{nodename}} {{type}}')], { unit: 'celsius', w: 12 }),
    row('CPU clocks and throttling'),
    ts('CPU clock vs max', [q(`avg by (nodename) (${hostSel('node_cpu_scaling_frequency_hertz')}) / avg by (nodename) (${hostSel('node_cpu_scaling_frequency_max_hertz')})`, '{{nodename}}')], { unit: 'percentunit', min: 0, max: 1.1, w: 8, desc: 'Sustained low clocks under load point at thermal or power limits.' }),
    ts('Thermal throttle events per hour', [q(`sum by (nodename) (increase(node_cpu_core_throttles_total[1h]) * ${unameFor()}) + sum by (nodename) (increase(node_cpu_package_throttles_total[1h]) * ${unameFor()})`, '{{nodename}}')], { unit: 'short', w: 8, bars: true, desc: 'Intel hosts (zeus, athena) report throttle events.' }),
    ts('CPU used', [q(`100 * (1 - avg by (nodename) (rate(node_cpu_seconds_total{mode="idle"}[$__rate_interval]) * ${unameFor()}))`, '{{nodename}}')], { unit: 'percent', min: 0, max: 100, w: 8 }),
    row('Power and reboots'),
    stat('Mains power (hermes AC)', [q('node_power_supply_online{power_supply="ACAD"}')], { mappings: [{ type: 'value', options: { 0: { text: 'On battery', color: 'red' }, 1: { text: 'On mains', color: 'green' } } }], colorMode: 'background', desc: 'hermes is a laptop, so its AC adapter tells you whether the house has power.' }),
    stat('Battery charge', [q('node_power_supply_capacity{power_supply="BAT0"}')], { unit: 'percent', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 25 }, { color: 'green', value: 60 }] } }),
    stat('Battery health', [q('node_power_supply_energy_full{power_supply="BAT0"} / node_power_supply_energy_full_design{power_supply="BAT0"}')], { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 0.6 }, { color: 'green', value: 0.8 }] }, desc: 'Full charge capacity vs design capacity.' }),
    stat('Battery cycles', [q('node_power_supply_cyclecount{power_supply="BAT0"}')], { decimals: 0 }),
    stat('Uptime', [q(`(time() - node_boot_time_seconds) * ${unameFor()}`, '{{nodename}}')], { unit: 'dtdurations', w: 8, textMode: 'value_and_name' }),
    ts('Unclean power losses (SMART counter)', [
      q(asNodename('max by (node) (smartctl_device_attribute{attribute_value_type="raw",attribute_name=~"Unexpect_Power_Loss_Ct|Unsafe_Shutdown_Count",node=~"$node"})'), '{{nodename}}'),
      q(asNodename('max by (node) (smartctl_extended_value{section="nvme_smart_health_information_log",field="unsafe_shutdowns",node=~"$node"})'), '{{nodename}}'),
    ], { stepped: true, fill: 0, w: 12, desc: 'Each step is a power cut or hard reset the SSD noticed.', calcs: ['lastNotNull', 'delta'] }),
    ts('Reboots', [q(`changes((max by (nodename) (node_boot_time_seconds{job="node-exporter"} * ${unameFor()}))[10m:1m]) > 0`, '{{nodename}}')], { bars: true, w: 12, unit: 'short', desc: 'Also shown as orange annotations on every timeline.', legend: 'list', calcs: [] }),
    row('Network links'),
    stat('Link speed', [q(`node_network_speed_bytes{device=~"eno1|eth0",instance!="rpi3"} * 8 * ${unameFor()} > 0`, '{{nodename}}')], { unit: 'bps', w: 6, h: 6, textMode: 'value_and_name', colorMode: 'background', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'green', value: 1e9 }] }, desc: 'Negotiated Ethernet speed. Anything below 1 Gb/s usually means a bad cable or switch port. apollo is a VM and reports no speed; the Raspberry Pi 3 is a 100 Mb/s device and is left out.' }),
    ts('Link speed history', [q(`max by (nodename) (node_network_speed_bytes{device=~"eno1|eth0",instance!="rpi3"} * 8 * ${unameFor()}) > 0`, '{{nodename}}')], { unit: 'bps', w: 18, h: 6, stepped: true, fill: 0, min: 0, thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'green', value: 1e9 }] }, thresholdLines: true, legend: 'list', calcs: [], customExtra: { thresholdsStyle: { mode: 'dashed' } }, desc: 'Drops below the dashed 1 Gb/s line are renegotiations to 100 or 10 Mb/s.' }),
    ts('Throughput', [
      q(`sum by (nodename) (rate(node_network_receive_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${unameFor()}) * 8`, '{{nodename}} in'),
      q(`-sum by (nodename) (rate(node_network_transmit_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${unameFor()}) * 8`, '{{nodename}} out'),
    ], { unit: 'bps', w: 6, h: 6, legend: 'list', calcs: [] }),
    ts('Link up/down changes per hour', [q(`max by (nodename) (increase(node_network_carrier_changes_total{device=~"eno1|eth0"}[1h]) * ${unameFor()}) > 0`, '{{nodename}}')], { bars: true, w: 6, h: 6, legend: 'list', calcs: [] }),
    ts('Errors and drops', [q(`sum by (nodename) ((rate(node_network_receive_errs_total{device=~"eno1|eth0"}[$__rate_interval]) + rate(node_network_transmit_errs_total{device=~"eno1|eth0"}[$__rate_interval]) + rate(node_network_receive_drop_total{device=~"eno1|eth0"}[$__rate_interval])) * ${unameFor()})`, '{{nodename}}')], { unit: 'pps', w: 6, h: 6, legend: 'list', calcs: [] }),
    row('Pressure stalls (PSI)'),
    ts('CPU waiting', [q(`rate(node_pressure_cpu_waiting_seconds_total[$__rate_interval]) * ${unameFor()}`, '{{nodename}}')], { unit: 'percentunit', w: 8, desc: 'Share of time at least one task waited for CPU.' }),
    ts('Memory stalled', [q(`rate(node_pressure_memory_stalled_seconds_total[$__rate_interval]) * ${unameFor()}`, '{{nodename}}')], { unit: 'percentunit', w: 8, desc: 'Share of time all tasks stalled on memory (reclaim/swap).' }),
    ts('I/O stalled', [q(`rate(node_pressure_io_stalled_seconds_total[$__rate_interval]) * ${unameFor()}`, '{{nodename}}')], { unit: 'percentunit', w: 8, desc: 'Share of time all tasks stalled on disk I/O.' }),
    row('Raspberry Pi (secondary DNS)'),
    stat('Temperature', [q('max(node_hwmon_temp_celsius{instance="rpi3"})')], { unit: 'celsius', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 70 }, { color: 'red', value: 80 }] } }),
    stat('Memory available', [q('node_memory_MemAvailable_bytes{instance="rpi3"} / node_memory_MemTotal_bytes{instance="rpi3"}')], { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 0.1 }, { color: 'green', value: 0.25 }] } }),
    stat('Root filesystem used', [q('1 - node_filesystem_avail_bytes{instance="rpi3",mountpoint="/"} / node_filesystem_size_bytes{instance="rpi3",mountpoint="/"}')], { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 0.75 }, { color: 'red', value: 0.9 }] } }),
    stat('Root read-only', [q('node_filesystem_readonly{instance="rpi3",mountpoint="/"}')], { mappings: [{ type: 'value', options: { 0: { text: 'Writable', color: 'green' }, 1: { text: 'READ-ONLY', color: 'red' } } }], colorMode: 'background', desc: 'An SD card that is failing gets remounted read-only.' }),
    stat('Load (5m)', [q('node_load5{instance="rpi3"}')], { decimals: 2, thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 3 }, { color: 'red', value: 4 }] } }),
    stat('Uptime', [q('time() - node_boot_time_seconds{instance="rpi3"}')], { unit: 'dtdurations' }),
  ],
});

// --------------------------------------------------------------- SSD Health
const DISK_VARS = [
  variable('node', 'Host', 'label_values(smartctl_device, node)'),
  variable('device', 'Disk', 'label_values(smartctl_device{node=~"$node"}, device)'),
];
const sel = 'node=~"$node",device=~"$device"';
// Seconds since the most recent SMART self-test (ATA log or NVMe log).
const LAST_TEST_HOURS = `max by (node, device) (smartctl_extended_value{section="ata_smart_self_test_log",field="extended.table[0].lifetime_hours",${sel}} or smartctl_extended_value{section="nvme_self_test_log",field="table[0].power_on_hours",${sel}})`;
const SINCE_TEST = `(max by (node, device) (smartctl_device_power_on_seconds{${sel}}) / 3600 - on (node, device) ${LAST_TEST_HOURS}) * 3600`;
// One row per self-test log entry: label "entry" is the log index (0 = newest).
const ataEntry = (field) => `max by (node, device, entry) (label_replace(smartctl_extended_value{section="ata_smart_self_test_log",field=~"extended.table.[0-9]+..${field}",${sel}}, "entry", "$1", "field", "extended.table.([0-9]+)..${field}"))`;
const nvmeEntry = (field) => `max by (node, device, entry) (label_replace(smartctl_extended_value{section="nvme_self_test_log",field=~"table.[0-9]+..${field}",${sel}}, "entry", "$1", "field", "table.([0-9]+)..${field}"))`;
const hoursAgo = (entryExpr) => `(max by (node, device) (smartctl_device_power_on_seconds{${sel}}) / 3600 - on (node, device) group_right () ${entryExpr}) * 3600`;
const TEST_TYPE = [{ type: 'value', options: { 0: { text: 'Offline', index: 3 }, 1: { text: 'Short', index: 0 }, 2: { text: 'Extended', index: 1 }, 3: { text: 'Conveyance', index: 2 } } }];
const ssd = dashboard({
  uid: 'ssd-health',
  title: 'Homelab / SSD Health',
  description: 'Wear, writes, temperature, error counters and self-tests for the physical SSDs in zeus, hermes and athena.',
  tags: ['hardware', 'storage'],
  vars: DISK_VARS,
  time: 'now-7d',
  refresh: '5m',
  panels: [
    row('Fleet'),
    table('Disks', [
      q(`max by (node, device, model_name, serial_number, firmware_version, protocol) (smartctl_device{${sel}})`),
      q(`max by (node, device) (smartctl_device_smart_status{${sel}})`),
      q(`max by (node, device) (smartctl_device_percentage_used{${sel}}) or max by (node, device) (100 - ${SATA_WEAR.replace('}', `,${sel}}`)})`),
      q(`max by (node, device) (smartctl_device_temperature{temperature_type="current",${sel}})`),
      q(`max by (node, device) (smartctl_device_power_on_seconds{${sel}})`),
      q(`max by (node, device) (smartctl_device_power_cycle_count{${sel}})`),
      q(`max by (node, device) (smartctl_device_attribute{attribute_value_type="raw",attribute_name=~"Unexpect_Power_Loss_Ct|Unsafe_Shutdown_Count",${sel}}) or max by (node, device) (smartctl_extended_value{section="nvme_smart_health_information_log",field="unsafe_shutdowns",${sel}})`),
      q(SINCE_TEST),
    ], {
      h: 6,
      transformations: mergeTransforms(
        { node: 'Host', device: 'Disk', model_name: 'Model', serial_number: 'Serial', firmware_version: 'Firmware', protocol: 'Bus', 'Value #B': 'SMART', 'Value #C': 'Endurance used', 'Value #D': 'Temp', 'Value #E': 'Powered on', 'Value #F': 'Power cycles', 'Value #G': 'Unclean shutdowns', 'Value #H': 'Since last self-test' },
        { hide: ['Value #A'] },
      ),
      overrides: [
        colOverride('SMART', { 'custom.cellOptions': colorCell, mappings: [{ type: 'value', options: { 0: { text: 'FAILED', color: 'red' }, 1: { text: 'PASSED', color: 'green' } } }] }),
        colOverride('Endurance used', { unit: 'percent', min: 0, max: 100, thresholds: T.wear, 'custom.cellOptions': { type: 'gauge', mode: 'basic', valueDisplayMode: 'text' } }),
        colOverride('Temp', { unit: 'celsius', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 50 }, { color: 'red', value: 55 }] }, 'custom.cellOptions': colorText }),
        colOverride('Powered on', { unit: 'dtdurations' }),
        colOverride('Since last self-test', { unit: 'dtdurations', noValue: 'never', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 10 * 86400 }] }, 'custom.cellOptions': colorText }),
      ],
    }),
    row('Wear and writes'),
    ts('Endurance used', [q(`max by (node, device) (smartctl_device_percentage_used{${sel}}) or max by (node, device) (100 - ${SATA_WEAR.replace('}', `,${sel}}`)})`, '{{node}} {{device}}')], { unit: 'percent', min: 0, max: 100, w: 8, thresholds: T.wear, thresholdLines: true, desc: 'NVMe "percentage used", or 100 minus the SATA vendor wear value (Samsung Wear_Leveling_Count, Kingston SSD_Life_Left).' }),
    ts('Host writes per day', [q(`sum by (nodename, device) (rate(node_disk_written_bytes_total{${DISKS}}[1d]) * ${unameFor(PHYS + ',nodename=~"$node"')}) * 86400`, '{{nodename}} {{device}}')], { unit: 'decbytes', w: 8, thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 50e9 }] }, thresholdLines: true, desc: '1-day rolling rate. Above ~50 GB/day a 128-250 GB consumer SSD uses up its TBW rating within a few years.' }),
    ts('Write throughput (live)', [q(`sum by (nodename, device) (rate(node_disk_written_bytes_total{${DISKS}}[$__rate_interval]) * ${unameFor(PHYS + ',nodename=~"$node"')})`, '{{nodename}} {{device}} write'), q(`sum by (nodename, device) (rate(node_disk_read_bytes_total{${DISKS}}[$__rate_interval]) * ${unameFor(PHYS + ',nodename=~"$node"')})`, '{{nodename}} {{device}} read')], { unit: 'Bps', w: 8 }),
    row('Temperature'),
    ts('Temperature and rated limit', [
      q(`max by (node, device) (smartctl_device_temperature{temperature_type="current",${sel}})`, '{{node}} {{device}}'),
      q(`max by (node, device) (smartctl_extended_value{section="temperature",field="op_limit_max",${sel}})`, '{{node}} {{device}} rated limit'),
    ], { unit: 'celsius', w: 16, overrides: [{ matcher: { id: 'byRegexp', options: '.*rated limit' }, properties: [{ id: 'custom.lineStyle', value: { fill: 'dash', dash: [10, 10] } }, { id: 'custom.fillOpacity', value: 0 }, { id: 'color', value: { mode: 'fixed', fixedColor: 'red' } }] }] }),
    stat('Lifetime max temperature', [q(`max by (node, device) (smartctl_extended_value{section="temperature",field="lifetime_max",${sel}})`, '{{node}} {{device}}')], { unit: 'celsius', w: 8, h: 8, textMode: 'value_and_name', thresholds: T.temp }),
    row('Error counters'),
    ts('Interface and media errors', [
      q(`max by (node, device, attribute_name) (smartctl_device_attribute{attribute_value_type="raw",attribute_name=~".*CRC_Error.*|Command_Timeout|Reallocated_Sector_Ct|Runtime_Bad_Block|Uncorrectable_Error_Cnt|Reported_Uncorrect|End-to-End_Error|Offline_Uncorrectable|Current_Pending_Sector",${sel}})`, '{{node}} {{attribute_name}}'),
      q(`max by (node, device) (smartctl_device_media_errors{${sel}})`, '{{node}} NVMe media errors'),
      q(`max by (node, device) (smartctl_device_error_log_count{${sel}} or smartctl_device_num_err_log_entries{${sel}})`, '{{node}} error log entries'),
    ], { stepped: true, fill: 0, w: 24, h: 9, calcs: ['lastNotNull', 'delta'], desc: 'Counters only ever go up. The "Delta" column is the change in the selected range: any increase is worth a look.' }),
    table('SATA attributes (normalized vs threshold)', [
      q(`max by (node, device, attribute_id, attribute_name) (smartctl_device_attribute{attribute_value_type="value",${sel}})`),
      q(`max by (node, device, attribute_id, attribute_name) (smartctl_device_attribute{attribute_value_type="thresh",${sel}})`),
      q(`max by (node, device, attribute_id, attribute_name) (smartctl_device_attribute{attribute_value_type="raw",${sel}})`),
    ], {
      h: 10,
      transformations: mergeTransforms({ node: 'Host', device: 'Disk', attribute_id: 'ID', attribute_name: 'Attribute', 'Value #A': 'Normalized', 'Value #B': 'Threshold', 'Value #C': 'Raw' }),
      desc: 'An attribute fails when Normalized drops to Threshold. Raw values are vendor-specific.',
      overrides: [colOverride('Normalized', { thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 20 }, { color: 'green', value: 50 }] }, 'custom.cellOptions': colorText })],
      sortBy: [{ displayName: 'Host', desc: false }],
    }),
    row('Self-tests (a short test runs weekly)'),
    ts('Time since last self-test', [q(SINCE_TEST, '{{node}} {{device}}')], { unit: 's', w: 16, h: 8, thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 10 * 86400 }] }, thresholdLines: true, fill: 0, desc: 'Drops to zero each time a test completes; a steady climb past 10 days means tests stopped running.' }),
    stat('Last self-test result', [
      q(`smartctl_extended_value{section="ata_smart_data",field="self_test.status.passed",${sel}}`, '{{node}} {{device}}'),
      q(`(smartctl_extended_value{section="nvme_self_test_log",field="table[0].self_test_result.value",${sel}} < bool 5) + (smartctl_extended_value{section="nvme_self_test_log",field="table[0].self_test_result.value",${sel}} > bool 7)`, '{{node}} {{device}}'),
    ], { w: 8, h: 8, textMode: 'value_and_name', colorMode: 'background', mappings: [{ type: 'value', options: { 0: { text: 'FAILED', color: 'red' }, 1: { text: 'Passed', color: 'green' } } }], desc: 'NVMe tests aborted by a reset or command are not counted as failures.' }),
    table('SATA self-test log', [
      q(ataEntry('type.value')),
      q(ataEntry('status.passed')),
      q(ataEntry('lifetime_hours')),
      q(hoursAgo(ataEntry('lifetime_hours'))),
    ], {
      w: 12, h: 9,
      transformations: mergeTransforms({ node: 'Host', device: 'Disk', entry: '#', 'Value #A': 'Type', 'Value #B': 'Result', 'Value #C': 'At power-on hour', 'Value #D': 'When' }),
      overrides: [
        colOverride('Type', { mappings: TEST_TYPE }),
        colOverride('Result', { 'custom.cellOptions': colorText, mappings: [{ type: 'value', options: { 0: { text: 'FAILED', color: 'red' }, 1: { text: 'Passed', color: 'green' } } }] }),
        colOverride('When', { unit: 'dtdurations', decimals: 0 }),
      ],
      sortBy: [{ displayName: 'At power-on hour', desc: true }],
      desc: 'Entry 0 is the newest. "When" is drive power-on time since the test, close to wall-clock time for always-on hosts.',
    }),
    table('NVMe self-test log', [
      q(nvmeEntry('self_test_code.value')),
      q(nvmeEntry('self_test_result.value')),
      q(nvmeEntry('power_on_hours')),
      q(hoursAgo(nvmeEntry('power_on_hours'))),
    ], {
      w: 12, h: 9,
      transformations: mergeTransforms({ node: 'Host', device: 'Disk', entry: '#', 'Value #A': 'Type', 'Value #B': 'Result', 'Value #C': 'At power-on hour', 'Value #D': 'When' }),
      overrides: [
        colOverride('Type', { mappings: TEST_TYPE }),
        colOverride('Result', { 'custom.cellOptions': colorText, mappings: [{ type: 'value', options: {
          0: { text: 'Passed', color: 'green', index: 0 }, 1: { text: 'Aborted (command)', color: 'text', index: 1 }, 2: { text: 'Aborted (reset)', color: 'text', index: 2 },
          3: { text: 'Aborted (namespace removed)', color: 'text', index: 3 }, 4: { text: 'Aborted (format)', color: 'text', index: 4 }, 5: { text: 'FAILED (fatal error)', color: 'red', index: 5 },
          6: { text: 'FAILED (segment)', color: 'red', index: 6 }, 7: { text: 'FAILED (segments)', color: 'red', index: 7 }, 8: { text: 'Aborted (unknown)', color: 'text', index: 8 } } }] }),
        colOverride('When', { unit: 'dtdurations', decimals: 0 }),
      ],
      sortBy: [{ displayName: 'At power-on hour', desc: true }],
    }),
    row('Link and collection'),
    stat('SATA link speed', [q(`smartctl_device_interface_speed{speed_type="current",${sel}}`, '{{node}} {{device}}')], { unit: 'bps', w: 8, textMode: 'value_and_name' }),
    stat('Report age', [q(`time() - smartctl_extended_collection_timestamp_seconds{${sel}}`, '{{node}}')], { unit: 's', w: 8, textMode: 'value_and_name', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 900 }] }, desc: 'How old the cached smartctl -x report is.' }),
    stat('Total written (NVMe)', [q(`smartctl_device_bytes_written{${sel}}`, '{{node}}')], { unit: 'decbytes', w: 8, textMode: 'value_and_name' }),
  ],
});

// ----------------------------------------------------------- Storage & Backups
const storage = dashboard({
  uid: 'storage-backups',
  title: 'Homelab / Storage & Backups',
  description: 'Longhorn volumes and disks, PVC usage, NFS traffic to TrueNAS, and whether CronJobs and backups are succeeding.',
  tags: ['storage'],
  time: 'now-24h',
  panels: [
    row('Longhorn'),
    stat('Healthy volumes', [q('count(longhorn_volume_robustness{state="healthy"} == 1) or vector(0)')], { thresholds: T.text }),
    stat('Degraded volumes', [q('count(longhorn_volume_robustness{state="degraded"} == 1) or vector(0)')], { thresholds: T.zeroGoodWarn, colorMode: 'background' }),
    stat('Faulted volumes', [q('count(longhorn_volume_robustness{state="faulted"} == 1) or vector(0)')], { thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Storage nodes ready', [q('sum(longhorn_node_status{condition="ready"})', 'ready'), q('count(longhorn_node_status{condition="ready"})', 'total')], { textMode: 'value_and_name', thresholds: T.text }),
    stat('Scheduled vs capacity', [q('sum(longhorn_node_storage_scheduled_bytes) / sum(longhorn_node_storage_capacity_bytes)')], { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 1 }, { color: 'red', value: 1.5 }] }, desc: 'Provisioned replica size against raw capacity (over 100% means over-provisioned).' }),
    stat('Volumes with a backup', [q('count(longhorn_volume_last_backup_at > 0) or vector(0)')], { thresholds: T.text }),
    bargauge('Disk used per node', [q('100 * longhorn_disk_usage_bytes / longhorn_disk_capacity_bytes', '{{node}}')], { unit: 'percent', min: 0, max: 100, thresholds: T.pct, w: 8, h: 6 }),
    bargauge('Volumes attached per node', [q('count by (node) (longhorn_volume_robustness == 1)', '{{node}}')], { w: 8, h: 6, thresholds: T.blue, decimals: 0 }),
    ts('Disk used per node', [q('longhorn_disk_usage_bytes', '{{node}}'), q('longhorn_disk_capacity_bytes', '{{node}} capacity')], { unit: 'bytes', w: 8, h: 6, legend: 'list', calcs: [], overrides: [{ matcher: { id: 'byRegexp', options: '.*capacity' }, properties: [{ id: 'custom.lineStyle', value: { fill: 'dash', dash: [10, 10] } }, { id: 'custom.fillOpacity', value: 0 }] }] }),
    table('Volumes', [
      q('max by (pvc_namespace, pvc, node) (longhorn_volume_capacity_bytes)'),
      q('max by (pvc_namespace, pvc, node) (longhorn_volume_actual_size_bytes)'),
      q('max by (pvc_namespace, pvc, node) (longhorn_volume_actual_size_bytes / longhorn_volume_capacity_bytes)'),
      q('max by (pvc_namespace, pvc, node, state) (longhorn_volume_robustness == 1)'),
      q('max by (pvc_namespace, pvc, node) (time() - longhorn_volume_last_backup_at > 0)'),
    ], {
      h: 10,
      transformations: mergeTransforms({ pvc_namespace: 'Namespace', pvc: 'PVC', node: 'Attached to', state: 'Health', 'Value #A': 'Size', 'Value #B': 'On disk', 'Value #C': 'On disk / size', 'Value #E': 'Last backup' }, { hide: ['Value #D'] }),
      overrides: [
        colOverride('Size', { unit: 'bytes' }), colOverride('On disk', { unit: 'bytes' }),
        colOverride('On disk / size', { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 0.95 }] }, 'custom.cellOptions': colorText }),
        colOverride('Health', { 'custom.cellOptions': colorText, mappings: [{ type: 'value', options: { healthy: { color: 'green', index: 0 }, degraded: { color: 'orange', index: 1 }, faulted: { color: 'red', index: 2 } } }] }),
        colOverride('Last backup', { unit: 'dtdurations', noValue: 'never' }),
      ],
      sortBy: [{ displayName: 'On disk / size', desc: true }],
    }),
    ts('Volume write throughput, top 10', [q('topk(10, longhorn_volume_write_throughput)', '{{pvc_namespace}}/{{pvc}}')], { unit: 'Bps', w: 12 }),
    ts('Volume write latency, top 10', [q('topk(10, longhorn_volume_write_latency) / 1e9', '{{pvc_namespace}}/{{pvc}}')], { unit: 's', w: 12, desc: 'Longhorn reports latency in nanoseconds.' }),
    row('PVCs'),
    bargauge('PVC space used', [q('100 * kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes', '{{namespace}}/{{persistentvolumeclaim}}')], { unit: 'percent', min: 0, max: 100, thresholds: T.pct, w: 12, h: 12 }),
    bargauge('PVC inodes used', [q('100 * kubelet_volume_stats_inodes_used / kubelet_volume_stats_inodes', '{{namespace}}/{{persistentvolumeclaim}}')], { unit: 'percent', min: 0, max: 100, thresholds: T.pct, w: 12, h: 12 }),
    row('NFS (TrueNAS 10.10.10.104)'),
    ts('NFS requests', [q(`sum by (nodename) (rate(node_nfs_requests_total[$__rate_interval]) * ${UNAME})`, '{{nodename}}')], { unit: 'reqps', w: 12, desc: 'Immich, the media library and Syncthing use NFS.' }),
    ts('NFS retransmissions', [q(`sum by (nodename) (rate(node_nfs_rpc_retransmissions_total[$__rate_interval]) * ${UNAME})`, '{{nodename}}')], { unit: 'reqps', w: 12, desc: 'Anything above zero means TrueNAS or the network is not keeping up.' }),
    row('CronJobs and backups'),
    table('CronJobs', [
      q('max by (namespace, cronjob, schedule) (kube_cronjob_info)'),
      q('max by (namespace, cronjob) (time() - kube_cronjob_status_last_successful_time)'),
      q('max by (namespace, cronjob) (time() - kube_cronjob_status_last_schedule_time)'),
      q('max by (namespace, cronjob) (kube_cronjob_status_active)'),
      q('max by (namespace, cronjob) (kube_cronjob_spec_suspend)'),
    ], {
      h: 8,
      transformations: mergeTransforms({ namespace: 'Namespace', cronjob: 'CronJob', schedule: 'Schedule', 'Value #B': 'Last success', 'Value #C': 'Last run', 'Value #D': 'Running', 'Value #E': 'Suspended' }, { hide: ['Value #A'] }),
      overrides: [
        colOverride('Last success', { unit: 'dtdurations', noValue: 'never', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 26 * 3600 }, { color: 'red', value: 8 * 86400 }] }, 'custom.cellOptions': colorText }),
        colOverride('Last run', { unit: 'dtdurations' }),
        colOverride('Suspended', { mappings: [{ type: 'value', options: { 0: { text: 'no' }, 1: { text: 'yes', color: 'orange' } } }] }),
      ],
    }),
    stat('Velero: last successful backup', [q('time() - velero_backup_last_successful_timestamp{schedule!=""}', '{{schedule}}')], { unit: 'dtdurations', w: 8, textMode: 'value_and_name', noValue: 'Velero not installed', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 26 * 3600 }] } }),
    stat('Velero: failures in range', [q('sum(increase(velero_backup_failure_total[$__range])) or vector(0)')], { w: 8, thresholds: T.zeroGood }),
    stat('CloudNativePG: last backup', [q('time() - cnpg_collector_last_available_backup_timestamp > 0', '{{cluster}}')], { unit: 'dtdurations', w: 8, textMode: 'value_and_name', noValue: 'No CNPG backups configured' }),
  ],
});

// ------------------------------------------------------------ Network & Edge
const network = dashboard({
  uid: 'network-edge',
  title: 'Homelab / Network & Edge',
  description: 'Traffic through Traefik, the Cloudflare tunnel and cluster DNS: request rates, errors and latency per backend.',
  tags: ['network'],
  vars: [variable('backend', 'Backend', 'label_values(traefik_service_requests_total, backend)')],
  panels: [
    row('Ingress (Traefik)'),
    stat('Requests/s', [q('sum(rate(traefik_entrypoint_requests_total[5m]))')], { unit: 'reqps', decimals: 2 }),
    stat('5xx share', [q('(sum(rate(traefik_entrypoint_requests_total{code=~"5.."}[5m])) or vector(0)) / sum(rate(traefik_entrypoint_requests_total[5m]))')], { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 0.01 }, { color: 'red', value: 0.05 }] } }),
    stat('p95 latency', [q('histogram_quantile(0.95, sum by (le) (rate(traefik_entrypoint_request_duration_seconds_bucket{protocol!="websocket"}[5m])))')], { unit: 's', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 1 }, { color: 'red', value: 3 }] } }),
    stat('Open connections', [q('sum(traefik_open_connections)')], { thresholds: T.text }),
    stat('Config last reloaded', [q('time() - traefik_config_last_reload_success')], { unit: 'dtdurations', thresholds: T.text }),
    stat('TLS certificate expiry', [q('min(traefik_tls_certs_not_after) - time()')], { unit: 'dtdurations', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 7 * 86400 }, { color: 'green', value: 21 * 86400 }] } }),
    ts('Requests by backend', [q('sum by (backend) (rate(traefik_service_requests_total{backend=~"$backend"}[$__rate_interval]))', '{{backend}}')], { unit: 'reqps', w: 12, h: 9 }),
    ts('Requests by entrypoint and status', [q('sum by (entrypoint, code) (rate(traefik_entrypoint_requests_total[$__rate_interval]))', '{{entrypoint}} {{code}}')], { unit: 'reqps', w: 12, h: 9, desc: 'websecure is internal, extsecure is traffic arriving through the Cloudflare tunnel.' }),
    ts('5xx by backend', [q('sum by (backend) (rate(traefik_service_requests_total{backend=~"$backend",code=~"5.."}[$__rate_interval]))', '{{backend}}')], { unit: 'reqps', w: 12, bars: true }),
    ts('p95 latency by backend', [q('histogram_quantile(0.95, sum by (backend, le) (rate(traefik_service_request_duration_seconds_bucket{backend=~"$backend",protocol!="websocket"}[10m]))) and on (backend) sum by (backend) (rate(traefik_service_request_duration_seconds_count{backend=~"$backend",protocol!="websocket"}[10m])) > 0', '{{backend}}')], { unit: 's', w: 12, spanNulls: true, desc: '10-minute window; backends without traffic in the window are left out.' }),
    row('Cloudflare tunnel'),
    stat('Edge connections', [q('sum(cloudflared_tunnel_ha_connections)')], { thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 1 }, { color: 'green', value: 4 }] }, desc: 'Each cloudflared replica keeps 4 connections to Cloudflare.' }),
    stat('Requests/s', [q('sum(rate(cloudflared_tunnel_total_requests[5m]))')], { unit: 'reqps', decimals: 2 }),
    stat('Origin errors', [q('sum(rate(cloudflared_tunnel_request_errors[5m])) / sum(rate(cloudflared_tunnel_total_requests[5m]))')], { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 0.01 }, { color: 'red', value: 0.05 }] } }),
    stat('Active TCP sessions', [q('sum(cloudflared_tcp_active_sessions)')], { thresholds: T.text }),
    stat('Edge locations', [q('count(count by (location) (cloudflared_tunnel_server_locations))')], { thresholds: T.text }),
    stat('Config version', [q('max(cloudflared_orchestration_config_version)')], { thresholds: T.text }),
    ts('Responses by status', [q('sum by (status_code) (rate(cloudflared_tunnel_response_by_code[$__rate_interval]))', '{{status_code}}')], { unit: 'reqps', w: 12, stack: true, fill: 40 }),
    ts('Edge connections per replica', [q('cloudflared_tunnel_ha_connections', '{{pod}}')], { w: 12, stepped: true, fill: 0 }),
    row('Cluster DNS (CoreDNS)'),
    ts('Queries by response code', [q('sum by (rcode) (rate(coredns_dns_responses_total[$__rate_interval]))', '{{rcode}}')], { unit: 'reqps', w: 8, stack: true, fill: 40 }),
    ts('Latency', [q('histogram_quantile(0.99, sum by (le) (rate(coredns_dns_request_duration_seconds_bucket[$__rate_interval])))', 'p99'), q('histogram_quantile(0.5, sum by (le) (rate(coredns_dns_request_duration_seconds_bucket[$__rate_interval])))', 'p50')], { unit: 's', w: 8 }),
    ts('Cache hit ratio', [q('sum(rate(coredns_cache_hits_total[$__rate_interval])) / sum(rate(coredns_cache_requests_total[$__rate_interval]))', 'hit ratio')], { unit: 'percentunit', min: 0, max: 1, w: 8 }),
  ],
});

// ---------------------------------------------------------------- Databases
const dbsel = 'cluster=~"$cluster"';
const databases = dashboard({
  uid: 'databases',
  title: 'Homelab / Databases',
  description: 'CloudNativePG clusters: availability, size, connections, throughput, cache efficiency, locks, vacuum health and WAL.',
  tags: ['databases'],
  vars: [variable('cluster', 'Cluster', 'label_values(cnpg_collector_up, cluster)')],
  panels: [
    row('Clusters'),
    table('Clusters', [
      q(`max by (namespace, cluster) (cnpg_collector_up{${dbsel}})`),
      q(`max by (namespace, cluster, full) (cnpg_collector_postgres_version{${dbsel}})`),
      q(`sum by (namespace, cluster) (cnpg_pg_database_size_bytes{${dbsel},datname!~"template.*|postgres"})`),
      q(`sum by (namespace, cluster) (cnpg_backends_total{${dbsel}})`),
      q(`max by (namespace, cluster) (cnpg_pg_settings_setting{name="max_connections",${dbsel}})`),
      q(`sum by (namespace, cluster) (rate(cnpg_pg_stat_database_blks_hit{${dbsel}}[5m])) / (sum by (namespace, cluster) (rate(cnpg_pg_stat_database_blks_hit{${dbsel}}[5m])) + sum by (namespace, cluster) (rate(cnpg_pg_stat_database_blks_read{${dbsel}}[5m])))`),
      q(`max by (namespace, cluster) (cnpg_pg_database_xid_age{${dbsel}})`),
      q(`max by (namespace, cluster) (time() - cnpg_pg_postmaster_start_time{${dbsel}})`),
    ], {
      h: 6,
      transformations: mergeTransforms({ namespace: 'Namespace', cluster: 'Cluster', full: 'Postgres', 'Value #A': 'Up', 'Value #C': 'Size', 'Value #D': 'Connections', 'Value #E': 'Max conn.', 'Value #F': 'Cache hit', 'Value #G': 'XID age', 'Value #H': 'Uptime' }, { hide: ['Value #B'] }),
      overrides: [
        colOverride('Up', { 'custom.cellOptions': colorCell, mappings: [{ type: 'value', options: { 0: { text: 'DOWN', color: 'red' }, 1: { text: 'up', color: 'green' } } }] }),
        colOverride('Size', { unit: 'bytes' }),
        colOverride('Cache hit', { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 0.9 }, { color: 'green', value: 0.98 }] }, 'custom.cellOptions': colorText }),
        colOverride('XID age', { thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 5e8 }, { color: 'red', value: 1.5e9 }] }, 'custom.cellOptions': colorText }),
        colOverride('Uptime', { unit: 'dtdurations' }),
      ],
      noValue: 'CloudNativePG metrics not scraped yet',
    }),
    row('Load'),
    ts('Transactions/s', [q(`sum by (cluster) (rate(cnpg_pg_stat_database_xact_commit{${dbsel}}[$__rate_interval]))`, '{{cluster}} commit'), q(`sum by (cluster) (rate(cnpg_pg_stat_database_xact_rollback{${dbsel}}[$__rate_interval]))`, '{{cluster}} rollback')], { unit: 'ops', w: 12 }),
    ts('Connections by state', [q(`sum by (cluster, state) (cnpg_backends_total{${dbsel}})`, '{{cluster}} {{state}}')], { w: 12, stack: true, fill: 40 }),
    ts('Rows', [q(`sum by (cluster) (rate(cnpg_pg_stat_database_tup_fetched{${dbsel}}[$__rate_interval]))`, '{{cluster}} fetched'), q(`sum by (cluster) (rate(cnpg_pg_stat_database_tup_inserted{${dbsel}}[$__rate_interval]) + rate(cnpg_pg_stat_database_tup_updated{${dbsel}}[$__rate_interval]) + rate(cnpg_pg_stat_database_tup_deleted{${dbsel}}[$__rate_interval]))`, '{{cluster}} written')], { unit: 'rowsps', w: 12 }),
    ts('Cache hit ratio', [q(`sum by (cluster) (rate(cnpg_pg_stat_database_blks_hit{${dbsel}}[$__rate_interval])) / (sum by (cluster) (rate(cnpg_pg_stat_database_blks_hit{${dbsel}}[$__rate_interval])) + sum by (cluster) (rate(cnpg_pg_stat_database_blks_read{${dbsel}}[$__rate_interval])))`, '{{cluster}}')], { unit: 'percentunit', max: 1, w: 12 }),
    row('Size and health'),
    ts('Database size', [q(`cnpg_pg_database_size_bytes{${dbsel},datname!~"template.*"}`, '{{cluster}}/{{datname}}')], { unit: 'bytes', w: 12 }),
    ts('Longest open transaction', [q(`max by (cluster) (cnpg_backends_max_tx_duration_seconds{${dbsel}})`, '{{cluster}}')], { unit: 's', w: 12, desc: 'Transactions left open block vacuum.' }),
    ts('Deadlocks and temp files', [q(`sum by (cluster) (increase(cnpg_pg_stat_database_deadlocks{${dbsel}}[$__rate_interval]))`, '{{cluster}} deadlocks'), q(`sum by (cluster) (rate(cnpg_pg_stat_database_temp_bytes{${dbsel}}[$__rate_interval]))`, '{{cluster}} temp bytes/s')], { w: 12 }),
    ts('WAL generated', [q(`sum by (cluster) (rate(cnpg_collector_wal_bytes{${dbsel}}[$__rate_interval]))`, '{{cluster}}')], { unit: 'Bps', w: 12 }),
    ts('Checkpoints', [q(`sum by (cluster) (increase(cnpg_pg_stat_bgwriter_checkpoints_timed{${dbsel}}[1h]))`, '{{cluster}} timed'), q(`sum by (cluster) (increase(cnpg_pg_stat_bgwriter_checkpoints_req{${dbsel}}[1h]))`, '{{cluster}} requested')], { w: 12, bars: true, desc: 'Many requested checkpoints mean max_wal_size is too small for the write load.' }),
    ts('WAL archiving failures', [q(`sum by (cluster) (increase(cnpg_pg_stat_archiver_failed_count{${dbsel}}[1h]))`, '{{cluster}}')], { w: 12, bars: true }),
  ],
});

// --------------------------------------------------------- Monitoring Stack
const monitoring = dashboard({
  uid: 'prometheus-health',
  title: 'Homelab / Monitoring Stack',
  description: 'Is the monitoring itself working: alert delivery, Prometheus load and retention, scrape health and the log pipeline.',
  tags: ['observability'],
  panels: [
    row('Alert delivery'),
    stat('Critical firing', [q(firing('critical'))], { thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Warning firing', [q(firing('warning'))], { thresholds: T.zeroGoodWarn, colorMode: 'background' }),
    stat('Info firing', [q(firing('info'))], { thresholds: T.text, desc: 'Info alerts are not sent anywhere; they only show here and in Alertmanager.' }),
    stat('Robusta', [q('max(kube_deployment_status_replicas_available{namespace="monitoring",deployment="robusta-runner"}) or vector(0)')], { mappings: [{ type: 'value', options: { 0: { text: 'DOWN', color: 'red' } } }, { type: 'range', options: { from: 1, to: 100, result: { text: 'Up', color: 'green' } } }], colorMode: 'background', desc: 'Warning and critical alerts reach Discord through Robusta.' }),
    stat('Notification failures (24h)', [q('sum(increase(alertmanager_notifications_failed_total[24h])) or vector(0)')], { thresholds: T.zeroGood, decimals: 0 }),
    stat('Prometheus → Alertmanager errors (24h)', [q('sum(increase(prometheus_notifications_errors_total[24h])) or vector(0)')], { thresholds: T.zeroGood, decimals: 0 }),
    ts('Firing alerts by severity', [q('count by (severity) (ALERTS{alertstate="firing",alertname!~"Watchdog|InfoInhibitor"})', '{{severity}}')], { w: 12, stack: true, fill: 40, overrides: [['critical', 'red'], ['warning', 'orange'], ['info', 'blue']].map(([n, c]) => colOverride(n, { color: { mode: 'fixed', fixedColor: c } })) }),
    ts('Notifications sent and failed', [q('sum by (integration) (increase(alertmanager_notifications_total{integration=~"webhook|discord"}[$__interval]))', '{{integration}} sent'), q('sum by (integration) (increase(alertmanager_notifications_failed_total{integration=~"webhook|discord"}[$__interval]))', '{{integration}} failed')], { unit: 'short', w: 12, bars: true, interval: '10m', desc: 'webhook = Robusta (then Discord); discord = the direct fallback receiver.' }),
    row('Prometheus'),
    stat('Targets up', [q('sum(up)', 'up'), q('count(up)', 'total')], { thresholds: T.text, textMode: 'value_and_name' }),
    stat('Targets down', [q('count(up == 0) or vector(0)')], { thresholds: T.zeroGoodWarn }),
    stat('Active series', [q('max(prometheus_tsdb_head_series)')], { thresholds: T.text }),
    stat('Samples/s', [q('sum(rate(prometheus_tsdb_head_samples_appended_total[5m]))')], { thresholds: T.text, decimals: 0 }),
    stat('Memory vs limit', [q('max(container_memory_working_set_bytes{namespace="monitoring",pod=~"prometheus-kube-prometheus-stack-prometheus-.*",container="prometheus"}) / max(kube_pod_container_resource_limits{namespace="monitoring",pod=~"prometheus-kube-prometheus-stack-prometheus-.*",container="prometheus",resource="memory"})')], { unit: 'percentunit', thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'orange', value: 0.75 }, { color: 'red', value: 0.9 }] } }),
    stat('Days of data kept', [q('(time() - max(prometheus_tsdb_lowest_timestamp_seconds)) / 86400')], { decimals: 1, thresholds: { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 14 }, { color: 'green', value: 25 }] }, desc: 'Retention is 30 days or 15 GiB, whichever is hit first.' }),
    stat('Storage vs retentionSize', [q('max(prometheus_tsdb_storage_blocks_bytes + prometheus_tsdb_wal_storage_size_bytes) / max(prometheus_tsdb_retention_limit_bytes)')], { unit: 'percentunit', thresholds: T.text }),
    stat('Rule failures (24h)', [q('sum(increase(prometheus_rule_evaluation_failures_total[24h])) or vector(0)')], { thresholds: T.zeroGood, decimals: 0 }),
    stat('Missed rule evaluations (24h)', [q('sum(increase(prometheus_rule_group_iterations_missed_total[24h])) or vector(0)')], { thresholds: T.zeroGoodWarn, decimals: 0 }),
    stat('Config reload', [q('min(prometheus_config_last_reload_successful)')], { mappings: [{ type: 'value', options: { 0: { text: 'FAILED', color: 'red' }, 1: { text: 'OK', color: 'green' } } }], colorMode: 'background' }),
    stat('WAL corruptions', [q('sum(prometheus_tsdb_wal_corruptions_total) or vector(0)')], { thresholds: T.zeroGood }),
    stat('Compaction failures', [q('sum(increase(prometheus_tsdb_compactions_failed_total[24h])) or vector(0)')], { thresholds: T.zeroGood }),
    ts('Active series', [q('max(prometheus_tsdb_head_series)', 'series')], { w: 8 }),
    ts('Memory', [q('max(container_memory_working_set_bytes{namespace="monitoring",pod=~"prometheus-kube-prometheus-stack-prometheus-.*",container="prometheus"})', 'working set'), q('max(kube_pod_container_resource_limits{namespace="monitoring",pod=~"prometheus-kube-prometheus-stack-prometheus-.*",container="prometheus",resource="memory"})', 'limit')], { unit: 'bytes', w: 8 }),
    ts('Slowest rule groups', [q('topk(5, max by (rule_group) (prometheus_rule_group_last_duration_seconds))', '{{rule_group}}')], { unit: 's', w: 8, legend: 'list', calcs: [] }),
    bargauge('Series by job', [q('sort_desc(sum by (job) (scrape_samples_post_metric_relabeling))', '{{job}}')], { w: 12, h: 10, thresholds: T.blue }),
    table('Targets down', [q('up == 0')], { w: 12, h: 10, transformations: mergeTransforms({ job: 'Job', instance: 'Instance', namespace: 'Namespace' }, { hide: ['Value', '__name__', 'endpoint', 'service', 'container', 'prometheus', 'metrics_path'] }), noValue: 'All targets up' }),
    ts('Slowest scrapes', [q('topk(8, max by (job, instance) (scrape_duration_seconds))', '{{job}} {{instance}}')], { unit: 's', w: 24, legend: 'list', calcs: [] }),
    row('Logs (Loki and Alloy)'),
    ts('Lines received by Loki', [q('sum(rate(loki_distributor_lines_received_total[$__rate_interval]))', 'lines/s')], { w: 8 }),
    ts('Lines discarded by Loki', [q('sum by (reason) (rate(loki_discarded_samples_total[$__rate_interval]))', '{{reason}}')], { w: 8, bars: true, desc: 'rate_limited means the ingestion limit was hit.' }),
    ts('Entries sent and dropped by Alloy', [q('sum by (node) (rate(loki_write_sent_entries_total[$__rate_interval]))', '{{node}} sent'), q('sum by (node) (rate(loki_write_dropped_entries_total[$__rate_interval])) > 0', '{{node}} dropped')], { w: 8 }),
  ],
});

// --------------------------------------------------------------------- Logs
// Pod logs shipped by Alloy to Loki. Error matching covers logfmt/JSON level
// fields and common words, so it is a heuristic, not an exact count.
const ERR = '|~ `(?i)(level=(error|fatal|crit)|"level":"(error|fatal|crit)"|\b(error|panic|fatal|exception|traceback)\b)`';
const LSEL = '{namespace=~"$namespace", app=~"$app"}';
const lokiVar = (name, label, query, o = {}) => ({
  name, label, type: 'query', datasource: LOKI, query, definition: query,
  multi: true, includeAll: true, allValue: '.*', current: { text: 'All', value: '$__all' }, refresh: 2, sort: 1, ...o,
});
const lq = (expr, legend = '', instant = false) => ({ expr, legendFormat: legend, queryType: instant ? 'instant' : 'range', editorMode: 'code' });
const logsDash = dashboard({
  uid: 'logs',
  title: 'Homelab / Logs',
  description: 'Pod log volume and errors from Loki: which namespaces and pods are noisy or failing, with a searchable log view.',
  tags: ['logs'],
  hidePrometheus: true,
  vars: [
    LOKI_VAR,
    lokiVar('namespace', 'Namespace', 'label_values(namespace)', { allValue: '.+' }),
    lokiVar('app', 'App', 'label_values({namespace=~"$namespace"}, app)', { allValue: '.*' }),
    { name: 'search', label: 'Search text', type: 'textbox', query: '', current: { text: '', value: '' } },
  ],
  time: 'now-6h',
  panels: [
    row('Volume'),
    ts('Log lines by namespace', [lq(`sum by (namespace) (count_over_time({namespace=~"$namespace"} [$__interval]))`, '{{namespace}}')], { ds: LOKI, bars: true, stack: true, fill: 80, w: 12, legend: 'list', calcs: [], desc: 'A sudden jump usually means something is crash-looping or stuck retrying.' }),
    ts('Log bytes by namespace', [lq(`sum by (namespace) (bytes_over_time({namespace=~"$namespace"} [$__interval]))`, '{{namespace}}')], { ds: LOKI, unit: 'decbytes', bars: true, stack: true, fill: 80, w: 12, legend: 'list', calcs: [], desc: 'Loki accepts 8 MB/s with a 16 MB burst; above that it drops lines.' }),
    bargauge('Noisiest pods in range', [lq(`topk(15, sum by (namespace, pod) (count_over_time(${LSEL} [$__range])))`, '{{namespace}}/{{pod}}', true)], { ds: LOKI, w: 12, h: 10, thresholds: { mode: 'absolute', steps: [{ color: 'blue', value: null }] }, decimals: 0 }),
    bargauge('Most error lines by pod in range', [lq(`topk(15, sum by (namespace, pod) (count_over_time(${LSEL} ${ERR} [$__range])))`, '{{namespace}}/{{pod}}', true)], { ds: LOKI, w: 12, h: 10, thresholds: { mode: 'absolute', steps: [{ color: 'orange', value: null }] }, decimals: 0, noValue: 'No errors' }),
    row('Errors'),
    ts('Error lines by namespace', [lq(`sum by (namespace) (count_over_time(${LSEL} ${ERR} [$__interval]))`, '{{namespace}}')], { ds: LOKI, bars: true, stack: true, fill: 80, w: 12, legend: 'list', calcs: [] }),
    ts('Lines by level label', [lq(`sum by (level) (count_over_time({namespace=~"$namespace", app=~"$app", level=~".+"} [$__interval]))`, '{{level}}')], { ds: LOKI, bars: true, stack: true, fill: 80, w: 12, legend: 'list', calcs: [], desc: 'Only JSON logs carry a level label (Alloy extracts it).' }),
    logs('Error lines', `${LSEL} |~ "(?i)$search" ${ERR}`, { h: 12 }),
    row('Search'),
    logs('Logs (namespace, app and search filters apply)', `${LSEL} |~ "(?i)$search"`, { h: 16 }),
  ],
});

for (const [path, dash] of [
  ['Infra/homelab-overview.json', overview],
  ['Infra/hardware-thermals.json', hardware],
  ['Infra/ssd-health.json', ssd],
  ['Infra/network-edge.json', network],
  ['Infra/prometheus-health.json', monitoring],
  ['Storage/storage-backups.json', storage],
  ['Applications/databases.json', databases],
  ['Applications/logs.json', logsDash],
]) {
  writeFileSync(join(ROOT, path), JSON.stringify(dash, null, 2) + '\n');
  console.log(`wrote ${path} (${dash.panels.filter((p) => p.type !== 'row').length} panels)`);
}
