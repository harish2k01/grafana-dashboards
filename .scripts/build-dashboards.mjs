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
  logs, LOKI, LOKI_VAR, stateTimeline,
} from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NODE_VAR = variable('node', 'Host', 'label_values(node_uname_info, nodename)');
const PHYS = 'nodename!~"apollo"'; // apollo is a VM; its disk lives on Proxmox
const DISKS = 'device=~"sda|nvme0n1"';
const firing = (sev) => `count(ALERTS{alertstate="firing",severity="${sev}",alertname!~"Watchdog|InfoInhibitor"}) or vector(0)`;
const host = (expr) => `${expr} * ${UNAME}`;
const hostSel = (expr) => `${expr} * ${unameFor()}`;

// ---------------------------------------------------------------- Overview
// One screen: is anything wrong, and where. Drill-down dashboards are linked
// in the header.
const STEPS = (list) => ({ mode: 'absolute', steps: list.map(([color, value]) => ({ color, value })) });
const LINK_T = STEPS([['red', null], ['green', 1e9]]);
const CERT_T = STEPS([['red', null], ['orange', 7 * 86400], ['green', 21 * 86400]]);
const SEV_COLORS = colOverride('Severity', { 'custom.cellOptions': colorText, mappings: [{ type: 'value', options: { critical: { color: 'red', index: 0 }, warning: { color: 'orange', index: 1 }, info: { color: 'blue', index: 2 } } }] });

const overview = dashboard({
  uid: 'homelab-overview',
  title: 'Homelab / Overview',
  description: 'Start here: what is firing, which services are down, and how each host is doing.',
  tags: ['operations'],
  annotations: [REBOOT_ANNOTATION],
  panels: [
    row('Right now'),
    stat('Critical alerts', [q(firing('critical'))], { w: 3, thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Warning alerts', [q(firing('warning'))], { w: 3, thresholds: T.zeroGoodWarn, colorMode: 'background' }),
    stat('Nodes not ready', [q('sum(kube_node_status_condition{condition="Ready",status="true"} == bool 0) or vector(0)')], { w: 3, thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Services down', [q('count(monitor_status == 0) or vector(0)')], { w: 3, thresholds: T.zeroGood, colorMode: 'background', desc: 'Uptime Kuma monitors currently down. Details on the Applications dashboard.' }),
    stat('Pods not running', [q('sum(kube_pod_status_phase{phase=~"Pending|Failed|Unknown"}) or vector(0)')], { w: 3, thresholds: T.zeroGoodWarn }),
    stat('Volumes not healthy', [q('count(longhorn_volume_robustness{state=~"degraded|faulted"} == 1) or vector(0)')], { w: 3, thresholds: T.zeroGood }),
    stat('Argo CD apps not OK', [q('count(argocd_app_info{health_status!="Healthy"} or argocd_app_info{sync_status!="Synced"}) or vector(0)')], { w: 3, thresholds: T.zeroGoodWarn, desc: 'Applications that are unhealthy or out of sync.' }),
    stat('Next certificate expiry', [q('min(certmanager_certificate_expiration_timestamp_seconds - time())')], { w: 3, unit: 'dtdurations', thresholds: CERT_T }),
    table('Firing alerts', [q('ALERTS{alertstate="firing",alertname!~"Watchdog|InfoInhibitor"}')], {
      h: 7,
      transformations: [
        { id: 'filterFieldsByName', options: { include: { names: ['alertname', 'severity', 'namespace', 'node', 'pod', 'container', 'cronjob', 'monitor_name', 'device', 'pvc'] } } },
        { id: 'organize', options: { renameByName: { alertname: 'Alert', severity: 'Severity', namespace: 'Namespace', node: 'Node', pod: 'Pod', container: 'Container', cronjob: 'CronJob', monitor_name: 'Service', device: 'Device', pvc: 'PVC' }, indexByName: { alertname: 0, severity: 1, namespace: 2, node: 3, pod: 4 } } },
      ],
      overrides: [SEV_COLORS],
      sortBy: [{ displayName: 'Severity', desc: false }],
    }),
    row('Hosts'),
    table('Hosts', [
      q(`max by (nodename) (100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m]))) * ${UNAME})`),
      q(`max by (nodename) (100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * ${UNAME})`),
      q(`max by (nodename) (100 * (1 - node_filesystem_avail_bytes{mountpoint=~"/|/var",fstype=~"xfs|ext4"} / node_filesystem_size_bytes{mountpoint=~"/|/var",fstype=~"xfs|ext4"}) * ${UNAME})`),
      q(`max by (nodename) (node_hwmon_temp_celsius * ${UNAME})`),
      q(`max by (nodename) (${asNodename(WEAR_USED)})`),
      q(`max by (nodename) (node_network_speed_bytes{device=~"eno1|eth0",instance!="rpi3"} * 8 * ${UNAME}) > 0`),
      q(`max by (nodename) ((time() - node_boot_time_seconds) * ${UNAME})`),
      q(`count by (nodename) (${asNodename('kube_pod_info{node!=""}')})`),
      q(`max by (nodename, os_image) (${asNodename('kube_node_info')})`),
    ], {
      h: 6,
      transformations: mergeTransforms(
        { nodename: 'Host', 'Value #A': 'CPU', 'Value #B': 'Memory', 'Value #C': 'Disk', 'Value #D': 'Hottest', 'Value #E': 'SSD wear', 'Value #F': 'Link', 'Value #G': 'Uptime', 'Value #H': 'Pods', os_image: 'OS' },
        { hide: ['Value #I'] },
      ),
      overrides: [
        ...['CPU', 'Memory', 'Disk'].map((c) => colOverride(c, { unit: 'percent', decimals: 0, thresholds: T.pct, 'custom.cellOptions': { type: 'gauge', mode: 'basic', valueDisplayMode: 'text' }, min: 0, max: 100 })),
        colOverride('Hottest', { unit: 'celsius', thresholds: T.temp, 'custom.cellOptions': colorText }),
        colOverride('SSD wear', { unit: 'percent', thresholds: T.wear, 'custom.cellOptions': colorText }),
        colOverride('Link', { unit: 'bps', thresholds: LINK_T, 'custom.cellOptions': colorText }),
        colOverride('Uptime', { unit: 'dtdurations' }),
      ],
    }),
    ts('CPU used', [q(`100 * (1 - avg by (nodename) (rate(node_cpu_seconds_total{mode="idle"}[$__rate_interval]) * ${UNAME}))`, '{{nodename}}')], { unit: 'percent', min: 0, max: 100, w: 8, legend: 'list', calcs: [] }),
    ts('Memory used', [q(`100 * (1 - max by (nodename) (node_memory_MemAvailable_bytes * ${UNAME}) / max by (nodename) (node_memory_MemTotal_bytes * ${UNAME}))`, '{{nodename}}')], { unit: 'percent', min: 0, max: 100, w: 8, legend: 'list', calcs: [] }),
    ts('Network in/out', [
      q(`sum by (nodename) (rate(node_network_receive_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${UNAME}) * 8`, '{{nodename}} in'),
      q(`-sum by (nodename) (rate(node_network_transmit_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${UNAME}) * 8`, '{{nodename}} out'),
    ], { unit: 'bps', w: 8, legend: 'list', calcs: [], desc: 'Outbound is drawn below zero.' }),
  ],
});

// ---------------------------------------------------------------- Hardware
const hardware = dashboard({
  uid: 'hardware-thermals',
  title: 'Homelab / Hardware',
  description: 'Are the machines healthy: temperatures against each sensor’s own limits, throttling, power, network links and pressure stalls.',
  tags: ['hardware'],
  vars: [NODE_VAR],
  annotations: [REBOOT_ANNOTATION],
  time: 'now-24h',
  panels: [
    row('Now'),
    stat('Hottest sensor', [q(`max by (nodename) (${hostSel('node_hwmon_temp_celsius')})`, '{{nodename}}')], { unit: 'celsius', thresholds: T.temp, w: 8, h: 5, colorMode: 'background', textMode: 'value_and_name' }),
    stat('Network link', [q(`node_network_speed_bytes{device=~"eno1|eth0",instance!="rpi3"} * 8 * ${unameFor()} > 0`, '{{nodename}}')], { unit: 'bps', w: 8, h: 5, textMode: 'value_and_name', colorMode: 'background', thresholds: LINK_T, desc: 'Negotiated Ethernet speed; below 1 Gb/s usually means a bad cable or switch port. apollo (VM) and the Pi (100 Mb/s port) are left out.' }),
    stat('Uptime', [q(`(time() - node_boot_time_seconds) * ${unameFor()}`, '{{nodename}}')], { unit: 'dtdurations', w: 8, h: 5, textMode: 'value_and_name' }),
    row('Temperatures'),
    ts('Hottest sensor per host', [q(`max by (nodename) (${hostSel('node_hwmon_temp_celsius{instance!="rpi3"}')})`, '{{nodename}}')], { unit: 'celsius', w: 12, thresholds: T.temp, thresholdLines: true, customExtra: { thresholdsStyle: { mode: 'dashed' } }, legend: 'list', calcs: [] }),
    ts('SSD temperature', [
      q(`max by (nodename) (${asNodename('smartctl_device_temperature{temperature_type="current",node=~"$node"}')})`, '{{nodename}}'),
      q(`max by (nodename) (${asNodename('smartctl_extended_value{section="temperature",field="op_limit_max",node=~"$node"}')})`, '{{nodename}} rated limit'),
    ], { unit: 'celsius', w: 12, legend: 'list', calcs: [], overrides: [{ matcher: { id: 'byRegexp', options: '.*rated limit' }, properties: [{ id: 'custom.lineStyle', value: { fill: 'dash', dash: [10, 10] } }, { id: 'custom.fillOpacity', value: 0 }] }] }),
    table('Sensors against their limits', [
      q(`max by (nodename, chip_name, sensor) (node_hwmon_temp_celsius * on (instance, chip) group_left (chip_name) max by (instance, chip, chip_name) (node_hwmon_chip_names) * ${unameFor()})`),
      q(`max by (nodename, chip_name, sensor) (node_hwmon_temp_max_celsius * on (instance, chip) group_left (chip_name) max by (instance, chip, chip_name) (node_hwmon_chip_names) * ${unameFor()})`),
      q(`max by (nodename, chip_name, sensor) (node_hwmon_temp_crit_celsius * on (instance, chip) group_left (chip_name) max by (instance, chip, chip_name) (node_hwmon_chip_names) * ${unameFor()})`),
    ], {
      w: 12, h: 8,
      transformations: mergeTransforms({ nodename: 'Host', chip_name: 'Chip', sensor: 'Sensor', 'Value #A': 'Now', 'Value #B': 'Max', 'Value #C': 'Critical' }),
      overrides: [colOverride('Now', { unit: 'celsius', thresholds: T.temp, 'custom.cellOptions': colorText }), colOverride('Max', { unit: 'celsius' }), colOverride('Critical', { unit: 'celsius' })],
      sortBy: [{ displayName: 'Now', desc: true }],
    }),
    ts('CPU throttling and clock', [
      q(`sum by (nodename) (increase(node_cpu_core_throttles_total[1h]) * ${unameFor()}) + sum by (nodename) (increase(node_cpu_package_throttles_total[1h]) * ${unameFor()}) > 0`, '{{nodename}} throttle events/h'),
      q(`100 * avg by (nodename) (${hostSel('node_cpu_scaling_frequency_hertz')}) / avg by (nodename) (${hostSel('node_cpu_scaling_frequency_max_hertz')})`, '{{nodename}} clock % of max'),
    ], { w: 12, h: 8, legend: 'list', calcs: [], desc: 'Throttle events mean the CPU got too hot. A low clock under load points at thermal or power limits.' }),
    row('Power'),
    stat('Mains power', [q('node_power_supply_online{power_supply="ACAD"}')], { w: 6, mappings: [{ type: 'value', options: { 0: { text: 'On battery', color: 'red' }, 1: { text: 'On mains', color: 'green' } } }], colorMode: 'background', desc: 'hermes’ AC adapter: the house-power sensor.' }),
    stat('hermes battery', [q('node_power_supply_capacity{power_supply="BAT0"}', 'charge'), q('100 * node_power_supply_energy_full{power_supply="BAT0"} / node_power_supply_energy_full_design{power_supply="BAT0"}', 'health')], { w: 6, unit: 'percent', textMode: 'value_and_name', thresholds: STEPS([['red', null], ['orange', 40], ['green', 70]]) }),
    ts('Unclean power losses', [
      q(asNodename('max by (node) (smartctl_device_attribute{attribute_value_type="raw",attribute_name=~"Unexpect_Power_Loss_Ct|Unsafe_Shutdown_Count",node=~"$node"})'), '{{nodename}}'),
      q(asNodename('max by (node) (smartctl_extended_value{section="nvme_smart_health_information_log",field="unsafe_shutdowns",node=~"$node"})'), '{{nodename}}'),
    ], { stepped: true, fill: 0, w: 12, h: 4, legend: 'list', calcs: ['delta'], desc: 'Each step is a power cut or hard reset the SSD noticed. Reboots appear as orange annotations.' }),
    row('Network'),
    ts('Link speed', [q(`max by (nodename) (node_network_speed_bytes{device=~"eno1|eth0",instance!="rpi3"} * 8 * ${unameFor()}) > 0`, '{{nodename}}')], { unit: 'bps', w: 12, h: 7, stepped: true, fill: 0, min: 0, thresholds: LINK_T, thresholdLines: true, customExtra: { thresholdsStyle: { mode: 'dashed' } }, legend: 'list', calcs: [], desc: 'Drops below the dashed 1 Gb/s line are renegotiations to 100 or 10 Mb/s.' }),
    ts('Throughput', [
      q(`sum by (nodename) (rate(node_network_receive_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${unameFor()}) * 8`, '{{nodename}} in'),
      q(`-sum by (nodename) (rate(node_network_transmit_bytes_total{device=~"eno1|eth0"}[$__rate_interval]) * ${unameFor()}) * 8`, '{{nodename}} out'),
    ], { unit: 'bps', w: 12, h: 7, legend: 'list', calcs: [], desc: 'Outbound is drawn below zero.' }),
    ts('Link drops and errors', [
      q(`max by (nodename) (increase(node_network_carrier_changes_total{device=~"eno1|eth0"}[1h]) * ${unameFor()}) > 0`, '{{nodename}} link changes/h'),
      q(`sum by (nodename) ((rate(node_network_receive_errs_total{device=~"eno1|eth0"}[$__rate_interval]) + rate(node_network_transmit_errs_total{device=~"eno1|eth0"}[$__rate_interval])) * ${unameFor()}) > 0`, '{{nodename}} errors/s'),
    ], { w: 24, h: 6, bars: true, legend: 'list', calcs: [], noValue: 'No link drops or errors' }),
    row('Pressure (time processes spend waiting)'),
    ts('CPU', [q(`rate(node_pressure_cpu_waiting_seconds_total[$__rate_interval]) * ${unameFor()}`, '{{nodename}}')], { unit: 'percentunit', w: 8, h: 6, legend: 'list', calcs: [] }),
    ts('Memory', [q(`rate(node_pressure_memory_waiting_seconds_total[$__rate_interval]) * ${unameFor()}`, '{{nodename}}')], { unit: 'percentunit', w: 8, h: 6, legend: 'list', calcs: [] }),
    ts('Disk I/O', [q(`rate(node_pressure_io_waiting_seconds_total[$__rate_interval]) * ${unameFor()}`, '{{nodename}}')], { unit: 'percentunit', w: 8, h: 6, legend: 'list', calcs: [] }),
    row('Raspberry Pi (secondary DNS)'),
    stat('Temperature', [q('max(node_hwmon_temp_celsius{instance="rpi3"})')], { w: 6, unit: 'celsius', thresholds: STEPS([['green', null], ['orange', 70], ['red', 80]]) }),
    stat('Memory available', [q('node_memory_MemAvailable_bytes{instance="rpi3"} / node_memory_MemTotal_bytes{instance="rpi3"}')], { w: 6, unit: 'percentunit', thresholds: STEPS([['red', null], ['orange', 0.1], ['green', 0.25]]) }),
    stat('SD card', [q('node_filesystem_readonly{instance="rpi3",mountpoint="/"}')], { w: 6, mappings: [{ type: 'value', options: { 0: { text: 'Writable', color: 'green' }, 1: { text: 'READ-ONLY', color: 'red' } } }], colorMode: 'background', desc: 'A failing SD card gets remounted read-only.' }),
    stat('Uptime', [q('time() - node_boot_time_seconds{instance="rpi3"}')], { w: 6, unit: 'dtdurations' }),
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
    ts('Endurance used', [q(`max by (node, device) (smartctl_device_percentage_used{${sel}}) or max by (node, device) (100 - ${SATA_WEAR.replace('}', `,${sel}}`)})`, '{{node}} {{device}}')], { unit: 'percent', min: 0, max: 100, w: 12, thresholds: T.wear, thresholdLines: true, desc: 'NVMe "percentage used", or 100 minus the SATA vendor wear value (Samsung Wear_Leveling_Count, Kingston SSD_Life_Left).' }),
    ts('Host writes per day', [q(`sum by (nodename, device) (rate(node_disk_written_bytes_total{${DISKS}}[1d]) * ${unameFor(PHYS + ',nodename=~"$node"')}) * 86400`, '{{nodename}} {{device}}')], { unit: 'decbytes', w: 12, thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 50e9 }] }, thresholdLines: true, desc: '1-day rolling rate. Above ~50 GB/day a 128-250 GB consumer SSD uses up its TBW rating within a few years.' }),
    row('Temperature'),
    ts('Temperature and rated limit', [
      q(`max by (node, device) (smartctl_device_temperature{temperature_type="current",${sel}})`, '{{node}} {{device}}'),
      q(`max by (node, device) (smartctl_extended_value{section="temperature",field="op_limit_max",${sel}})`, '{{node}} {{device}} rated limit'),
    ], { unit: 'celsius', w: 24, overrides: [{ matcher: { id: 'byRegexp', options: '.*rated limit' }, properties: [{ id: 'custom.lineStyle', value: { fill: 'dash', dash: [10, 10] } }, { id: 'custom.fillOpacity', value: 0 }, { id: 'color', value: { mode: 'fixed', fixedColor: 'red' } }] }] }),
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
  ],
});

// ----------------------------------------------------------- Storage & Backups
// Days until full from the 7-day growth trend; only things that fill within a
// year are shown, so the panel is empty when nothing is a concern.
// Series are aggregated before the trend is taken: a volume that moves to
// another node starts a new series, and a per-series trend over a short series
// is wildly wrong.
const daysUntilFull = (used, cap, by) => `(max by (${by}) (${cap}) - max by (${by}) (${used})) / (deriv((max by (${by}) (${used}))[7d:1h]) > 0) / 86400 < 365`;
// New PVCs (for example right after a database migration) look like they grow
// explosively while their data is copied in; only trend PVCs older than 3 days.
const PVC_SETTLED = ' and on (namespace, persistentvolumeclaim) (time() - max by (namespace, persistentvolumeclaim) (kube_persistentvolumeclaim_created) > 3 * 86400)';
// Claims labelled for Longhorn's backup jobs, with the label names Longhorn's own metrics use.
const BACKUP_CLAIMS = 'max by (pvc_namespace, pvc) (label_replace(label_replace(kube_persistentvolumeclaim_labels{label_recurring_job_group_longhorn_io_backup="enabled"}, "pvc_namespace", "$1", "namespace", "(.+)"), "pvc", "$1", "persistentvolumeclaim", "(.+)"))';
const LAST_BACKUP_AGE = `((time() - (max by (pvc_namespace, pvc) (longhorn_volume_last_backup_at{pvc!=""}) > 0)) and on (pvc_namespace, pvc) ${BACKUP_CLAIMS})`;
// Longhorn's per-backup metrics only name the volume; add its claim.
const perClaim = (expr) => `sum by (pvc_namespace, pvc) (${expr} * on (volume) group_left (pvc_namespace, pvc) max by (volume, pvc_namespace, pvc) (longhorn_volume_capacity_bytes{pvc!=""} > bool 0))`;
const storage = dashboard({
  uid: 'storage-backups',
  title: 'Homelab / Storage & Backups',
  description: 'Is storage healthy and backed up: Longhorn volumes and disks, PVC space and growth, NFS to TrueNAS, and CronJob/backup success.',
  tags: ['storage'],
  time: 'now-24h',
  panels: [
    row('Longhorn'),
    stat('Healthy volumes', [q('count(longhorn_volume_robustness{state="healthy"} == 1) or vector(0)')], { w: 8, thresholds: T.text }),
    stat('Degraded or faulted', [q('count(longhorn_volume_robustness{state=~"degraded|faulted"} == 1) or vector(0)')], { w: 8, thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Storage nodes ready', [q('sum(longhorn_node_status{condition="ready"})', 'ready'), q('count(longhorn_node_status{condition="ready"})', 'of')], { w: 8, textMode: 'value_and_name', thresholds: T.text }),
    bargauge('Disk used per node', [q('100 * longhorn_disk_usage_bytes / longhorn_disk_capacity_bytes', '{{node}}')], { unit: 'percent', min: 0, max: 100, thresholds: T.pct, w: 8, h: 6 }),
    bargauge('Days until disk full', [q(daysUntilFull('longhorn_disk_usage_bytes', 'longhorn_disk_capacity_bytes', 'node'), '{{node}}')], { unit: 'd', w: 8, h: 6, decimals: 0, thresholds: STEPS([['red', null], ['orange', 30], ['green', 90]]), noValue: 'No disk fills within a year', desc: 'At the last 7 days’ growth rate.' }),
    ts('Disk used per node', [q('longhorn_disk_usage_bytes', '{{node}}'), q('longhorn_disk_capacity_bytes', '{{node}} capacity')], { unit: 'bytes', w: 8, h: 6, legend: 'list', calcs: [], overrides: [{ matcher: { id: 'byRegexp', options: '.*capacity' }, properties: [{ id: 'custom.lineStyle', value: { fill: 'dash', dash: [10, 10] } }, { id: 'custom.fillOpacity', value: 0 }] }] }),
    table('Volumes', [
      q('max by (pvc_namespace, pvc, node) (longhorn_volume_capacity_bytes)'),
      q('max by (pvc_namespace, pvc, node) (longhorn_volume_actual_size_bytes)'),
      q('max by (pvc_namespace, pvc, node, state) (longhorn_volume_robustness == 1)'),
    ], {
      h: 9,
      transformations: mergeTransforms({ pvc_namespace: 'Namespace', pvc: 'PVC', node: 'Attached to', state: 'Health', 'Value #A': 'Size', 'Value #B': 'On disk' }, { hide: ['Value #C'] }),
      overrides: [
        colOverride('Size', { unit: 'bytes' }), colOverride('On disk', { unit: 'bytes' }),
        colOverride('Health', { 'custom.cellOptions': colorText, mappings: [{ type: 'value', options: { healthy: { color: 'green', index: 0 }, degraded: { color: 'orange', index: 1 }, faulted: { color: 'red', index: 2 } } }] }),
      ],
      sortBy: [{ displayName: 'Health', desc: true }],
    }),
    row('Who is writing (disk wear)'),
    ts('Writes per disk', [q(`sum by (nodename, device) (rate(node_disk_written_bytes_total{device=~"sda|nvme0n1|mmcblk0"}[1h]) * ${UNAME}) * 86400`, '{{nodename}} {{device}}')], { unit: 'decbytes', w: 24, h: 7, legend: 'table', calcs: ['lastNotNull', 'mean', 'max'], thresholds: STEPS([['green', null], ['red', 50e9]]), thresholdLines: true, customExtra: { thresholdsStyle: { mode: 'dashed' } }, desc: 'Bytes written per day (1-hour rolling rate). apollo is a VM: its writes land on the Proxmox host’s SSD. The Pi writes to its SD card. Above the dashed 50 GB/day line a consumer SSD wears out within a few years.' }),
    bargauge('Volumes writing the most', [q('topk(12, avg_over_time((sum by (pvc_namespace, pvc) (longhorn_volume_write_throughput))[$__range:5m])) * 86400', '{{pvc_namespace}}/{{pvc}}')], { unit: 'decbytes', w: 12, h: 10, decimals: 1, thresholds: STEPS([['green', null], ['orange', 10e9], ['red', 25e9]]), desc: 'Average bytes per day an app writes to its Longhorn volume over the selected range. Longhorn writes each byte once per replica, so the disks see 2× this.' }),
    bargauge('Pods writing the most', [q('topk(12, sum by (namespace, pod) (rate(container_fs_writes_bytes_total{container!="",namespace!="longhorn-system"}[$__range]))) * 86400', '{{namespace}}/{{pod}}')], { unit: 'decbytes', w: 12, h: 10, decimals: 1, thresholds: STEPS([['green', null], ['orange', 10e9], ['red', 25e9]]), desc: 'Average bytes per day each pod writes, to its volumes and to the node disk (container layer, emptyDir, logs). Longhorn’s own replica traffic is left out.' }),
    row('PVCs'),
    bargauge('PVC space used, top 15', [q('topk(15, 100 * kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes)', '{{namespace}}/{{persistentvolumeclaim}}')], { unit: 'percent', min: 0, max: 100, thresholds: T.pct, w: 12, h: 10 }),
    bargauge('PVCs filling up (days until full)', [q(`bottomk(15, ${daysUntilFull('kubelet_volume_stats_used_bytes', 'kubelet_volume_stats_capacity_bytes', 'namespace, persistentvolumeclaim')}${PVC_SETTLED})`, '{{namespace}}/{{persistentvolumeclaim}}')], { unit: 'd', w: 12, h: 10, decimals: 0, thresholds: STEPS([['red', null], ['orange', 30], ['green', 90]]), noValue: 'No PVC fills within a year', desc: 'PVCs that are growing, soonest to fill first, at the last 7 days’ rate. PVCs younger than 3 days are left out while their initial data settles.' }),
    row('NFS (TrueNAS 10.10.10.104)'),
    ts('NFS requests', [q(`sum by (nodename) (rate(node_nfs_requests_total[$__rate_interval]) * ${UNAME})`, '{{nodename}}')], { unit: 'reqps', w: 12, h: 6, legend: 'list', calcs: [], desc: 'Immich, the media library and Syncthing use NFS.' }),
    ts('NFS retransmissions', [q(`sum by (nodename) (rate(node_nfs_rpc_retransmissions_total[$__rate_interval]) * ${UNAME})`, '{{nodename}}')], { unit: 'reqps', w: 12, h: 6, legend: 'list', calcs: [], desc: 'Anything above zero means TrueNAS or the network is not keeping up.' }),
    row('Volume backups (Longhorn to the NAS)'),
    stat('Backed up in the last 26 hours', [q(`count(${LAST_BACKUP_AGE} < 26 * 3600) or vector(0)`, 'volumes'), q(`count(${BACKUP_CLAIMS}) or vector(0)`, 'chosen')], { w: 6, textMode: 'value_and_name', thresholds: T.text, desc: 'Only volumes whose claims have the backup labels are backed up. The labels are set in each app’s values file.' }),
    stat('Oldest last backup', [q(`max(${LAST_BACKUP_AGE})`)], { unit: 'dtdurations', w: 6, noValue: 'No backups yet', thresholds: STEPS([['green', null], ['red', 26 * 3600]]), desc: 'Time since the last backup of the chosen volume that has waited longest. Red after 26 hours.' }),
    stat('Failed backups', [q('count(longhorn_backup_state == 4) or vector(0)')], { w: 6, thresholds: T.zeroGood, colorMode: 'background', desc: 'Backups that Longhorn still lists with an error.' }),
    stat('Backup folder on the NAS', [q('1 - max(longhorn_backup_target_status{condition="unavailable"})')], { w: 6, thresholds: STEPS([['red', null], ['green', 1]]), mappings: [{ type: 'value', options: { 0: { text: 'Unreachable' }, 1: { text: 'Available' } } }], noValue: 'Unreachable' }),
    table('Backups per volume', [
      q(BACKUP_CLAIMS),
      q(LAST_BACKUP_AGE),
      q(perClaim('count by (volume) (longhorn_backup_state == 3)')),
      q(perClaim('max by (volume) (longhorn_backup_actual_size_bytes)')),
    ], {
      w: 14, h: 10,
      transformations: mergeTransforms({ pvc_namespace: 'Namespace', pvc: 'PVC', 'Value #B': 'Last backup', 'Value #C': 'Backups kept', 'Value #D': 'Largest backup' }, { hide: ['Value #A'] }),
      overrides: [
        colOverride('Last backup', { unit: 'dtdurations', noValue: 'never', thresholds: STEPS([['green', null], ['red', 26 * 3600]]), 'custom.cellOptions': colorText }),
        colOverride('Backups kept', { noValue: '0' }),
        colOverride('Largest backup', { unit: 'bytes' }),
      ],
      sortBy: [{ displayName: 'Last backup', desc: true }],
    }),
    bargauge('Volume backup size, top 15', [q(`topk(15, ${perClaim('max by (volume) (longhorn_backup_actual_size_bytes)')})`, '{{pvc_namespace}}/{{pvc}}')], { unit: 'bytes', w: 10, h: 10, thresholds: T.text, noValue: 'No backups yet', desc: 'Largest backup of each volume. Unchanged blocks are stored once, so the space used on the NAS is less than the sum of all backups.' }),
    row('CronJobs'),
    table('CronJobs', [
      q('max by (namespace, cronjob, schedule) (kube_cronjob_info)'),
      q('max by (namespace, cronjob) (time() - kube_cronjob_status_last_successful_time)'),
      q('max by (namespace, cronjob) (kube_cronjob_spec_suspend)'),
    ], {
      w: 24, h: 7,
      transformations: mergeTransforms({ namespace: 'Namespace', cronjob: 'CronJob', schedule: 'Schedule', 'Value #B': 'Last success', 'Value #C': 'Suspended' }, { hide: ['Value #A'] }),
      overrides: [
        colOverride('Last success', { unit: 'dtdurations', noValue: 'never', thresholds: STEPS([['green', null], ['orange', 26 * 3600], ['red', 8 * 86400]]), 'custom.cellOptions': colorText }),
        colOverride('Suspended', { mappings: [{ type: 'value', options: { 0: { text: 'no' }, 1: { text: 'yes', color: 'orange' } } }] }),
      ],
    }),
  ],
});

// ------------------------------------------------------------ Network & Edge
const network = dashboard({
  uid: 'network-edge',
  title: 'Homelab / Network & Edge',
  description: 'Is the way in working: Traefik, the Cloudflare tunnel, cluster DNS and certificate expiry. Per-app traffic is on the Applications dashboard.',
  tags: ['network'],
  panels: [
    row('Ingress (Traefik)'),
    stat('Requests/s', [q('sum(rate(traefik_entrypoint_requests_total[5m]))')], { w: 6, unit: 'reqps', decimals: 2, thresholds: T.text }),
    stat('Server errors (5xx)', [q('(sum(rate(traefik_entrypoint_requests_total{code=~"5.."}[5m])) or vector(0)) / sum(rate(traefik_entrypoint_requests_total[5m]))')], { w: 6, unit: 'percentunit', thresholds: STEPS([['green', null], ['orange', 0.01], ['red', 0.05]]) }),
    stat('p95 latency', [q('histogram_quantile(0.95, sum by (le) (rate(traefik_entrypoint_request_duration_seconds_bucket{protocol!="websocket"}[5m])))')], { w: 6, unit: 's', thresholds: STEPS([['green', null], ['orange', 1], ['red', 3]]) }),
    stat('Open connections', [q('sum(traefik_open_connections)')], { w: 6, thresholds: T.text }),
    ts('Requests by entrypoint and status', [q('sum by (entrypoint, code) (rate(traefik_entrypoint_requests_total[$__rate_interval]))', '{{entrypoint}} {{code}}')], { unit: 'reqps', w: 12, legend: 'list', calcs: [], desc: 'websecure = internal; extsecure = arriving through the Cloudflare tunnel.' }),
    ts('Latency', [
      q('histogram_quantile(0.5, sum by (le) (rate(traefik_entrypoint_request_duration_seconds_bucket{protocol!="websocket"}[$__rate_interval])))', 'p50'),
      q('histogram_quantile(0.95, sum by (le) (rate(traefik_entrypoint_request_duration_seconds_bucket{protocol!="websocket"}[$__rate_interval])))', 'p95'),
    ], { unit: 's', w: 12, legend: 'list', calcs: [], spanNulls: true }),
    row('Cloudflare tunnel'),
    stat('Edge connections', [q('sum(cloudflared_tunnel_ha_connections)')], { w: 8, thresholds: STEPS([['red', null], ['orange', 1], ['green', 4]]), desc: 'Each cloudflared replica keeps 4 connections to Cloudflare.' }),
    stat('Requests/s', [q('sum(rate(cloudflared_tunnel_total_requests[5m]))')], { w: 8, unit: 'reqps', decimals: 2, thresholds: T.text }),
    stat('Origin errors', [q('sum(rate(cloudflared_tunnel_request_errors[5m])) / sum(rate(cloudflared_tunnel_total_requests[5m]))')], { w: 8, unit: 'percentunit', thresholds: STEPS([['green', null], ['orange', 0.01], ['red', 0.05]]) }),
    ts('Responses by status', [q('sum by (status_code) (rate(cloudflared_tunnel_response_by_code[$__rate_interval]))', '{{status_code}}')], { unit: 'reqps', w: 12, stack: true, fill: 40, legend: 'list', calcs: [] }),
    ts('Edge connections per replica', [q('cloudflared_tunnel_ha_connections', '{{pod}}')], { w: 12, stepped: true, fill: 0, legend: 'list', calcs: [] }),
    row('Cluster DNS (CoreDNS)'),
    ts('Queries by response code', [q('sum by (rcode) (rate(coredns_dns_responses_total[$__rate_interval]))', '{{rcode}}')], { unit: 'reqps', w: 8, stack: true, fill: 40, legend: 'list', calcs: [] }),
    ts('Latency', [q('histogram_quantile(0.99, sum by (le) (rate(coredns_dns_request_duration_seconds_bucket[$__rate_interval])))', 'p99'), q('histogram_quantile(0.5, sum by (le) (rate(coredns_dns_request_duration_seconds_bucket[$__rate_interval])))', 'p50')], { unit: 's', w: 8, legend: 'list', calcs: [] }),
    ts('Cache hit ratio', [q('sum(rate(coredns_cache_hits_total[$__rate_interval])) / sum(rate(coredns_cache_requests_total[$__rate_interval]))', 'hit ratio')], { unit: 'percentunit', min: 0, max: 1, w: 8, legend: 'list', calcs: [] }),
    row('Certificates'),
    table('cert-manager certificates', [
      q('max by (exported_namespace, name) (certmanager_certificate_expiration_timestamp_seconds - time())'),
      q('max by (exported_namespace, name) (certmanager_certificate_ready_status{condition="True"})'),
    ], {
      w: 12, h: 6,
      transformations: mergeTransforms({ exported_namespace: 'Namespace', name: 'Certificate', 'Value #A': 'Expires in', 'Value #B': 'Ready' }),
      overrides: [
        colOverride('Expires in', { unit: 'dtdurations', thresholds: CERT_T, 'custom.cellOptions': colorText }),
        colOverride('Ready', { 'custom.cellOptions': colorText, mappings: [{ type: 'value', options: { 0: { text: 'NO', color: 'red' }, 1: { text: 'yes', color: 'green' } } }] }),
      ],
    }),
    table('Other endpoints (Uptime Kuma)', [q('min by (monitor_name) (monitor_cert_days_remaining) * 86400 and on (monitor_name) max by (monitor_name) (monitor_cert_is_valid) == 1')], {
      w: 12, h: 6,
      transformations: mergeTransforms({ monitor_name: 'Service', Value: 'Expires in' }),
      overrides: [colOverride('Expires in', { unit: 'dtdurations', thresholds: CERT_T, 'custom.cellOptions': colorText })],
      sortBy: [{ displayName: 'Expires in', desc: false }],
      desc: 'HTTPS monitors in Uptime Kuma, including Proxmox, PBS and TrueNAS, which cert-manager does not manage.',
    }),
  ],
});

// ------------------------------------------------------------ Internet Speed
// Speedtest Tracker exposes only its latest result, every 3 hours by default.
// The server, status and pod are labels, so each metric is reduced to one
// series first. A failed test exports result_id but no measurements, which
// leaves a gap in the charts.
const st = (metric, sel = '') => `max(speedtest_tracker_${metric}${sel})`;
const SPEED_T = STEPS([['red', null], ['green', 80e6]]); // same limit as the alerts in homelab-ops
const DOWN_UP = [colOverride('Download', { color: { mode: 'fixed', fixedColor: 'blue' } }), colOverride('Upload', { color: { mode: 'fixed', fixedColor: 'purple' } })];
// Each new result changes the id; the first one in the range is not a change, hence the + 1.
const testsInRange = (sel = '') => `(changes(${st('result_id', sel)}[$__range:2m]) + 1) or vector(0)`;
const byServer = (metric) => `avg_over_time((max by (server_name) (speedtest_tracker_${metric}))[$__range:2m])`;
const internet = dashboard({
  uid: 'internet-speed',
  title: 'Homelab / Internet Speed',
  description: 'Is the internet connection as fast as it should be: Speedtest Tracker results, measured from the cluster and not over Wi-Fi.',
  tags: ['network'],
  time: 'now-7d',
  refresh: '5m',
  panels: [
    row('Latest test'),
    stat('Result', [q(`${st('result_id', '{status="completed"}')} > bool 0 or ${st('result_id', '{status!="completed"}')} * 0`)], { thresholds: T.up, mappings: [{ type: 'value', options: { 0: { text: 'Failed', color: 'red', index: 0 }, 1: { text: 'Completed', color: 'green', index: 1 } } }] }),
    stat('Download', [q(st('download_bits'))], { unit: 'bps', decimals: 0, thresholds: SPEED_T, desc: 'Red below 80 Mbit/s.' }),
    stat('Upload', [q(st('upload_bits'))], { unit: 'bps', decimals: 0, thresholds: SPEED_T, desc: 'Red below 80 Mbit/s.' }),
    stat('Ping', [q(st('ping_ms'))], { unit: 'ms', decimals: 0, thresholds: T.text }),
    stat('Packet loss', [q(st('packet_loss_percent'))], { unit: 'percent', decimals: 1, thresholds: STEPS([['green', null], ['orange', 1], ['red', 5]]), noValue: 'Not measured', desc: 'Not every test server reports packet loss.' }),
    stat('Failed tests in range', [q(testsInRange('{status="failed"}'))], { thresholds: T.zeroGoodWarn }),
    row('History'),
    ts('Download and upload', [q(st('download_bits'), 'Download'), q(st('upload_bits'), 'Upload')], { w: 24, h: 10, unit: 'bps', min: 0, stepped: true, fill: 0, calcs: ['lastNotNull', 'min', 'mean', 'max'], thresholds: STEPS([['red', null], ['transparent', 80e6]]), thresholdLines: true, overrides: DOWN_UP, desc: 'Each step is one test. A gap is a failed test. The red area is below the 80 Mbit/s alert limit.' }),
    ts('Latency', [q(st('ping_ms'), 'Idle'), q(st('download_latency_iqm_ms'), 'While downloading'), q(st('upload_latency_iqm_ms'), 'While uploading')], { unit: 'ms', min: 0, stepped: true, fill: 0, calcs: ['lastNotNull', 'mean', 'max'], desc: 'Latency that climbs far above idle during a transfer makes calls and games lag.' }),
    ts('Jitter', [q(st('ping_jitter_ms'), 'Idle'), q(st('download_jitter_ms'), 'While downloading'), q(st('upload_jitter_ms'), 'While uploading')], { unit: 'ms', min: 0, stepped: true, fill: 0, calcs: ['lastNotNull', 'mean', 'max'] }),
    row('Test servers'),
    table('Average by test server', [q(byServer('download_bits')), q(byServer('upload_bits')), q(byServer('ping_ms'))], {
      h: 7,
      transformations: mergeTransforms({ server_name: 'Server', 'Value #A': 'Download', 'Value #B': 'Upload', 'Value #C': 'Ping' }),
      overrides: [
        ...['Download', 'Upload'].map((c) => colOverride(c, { unit: 'bps', decimals: 0, thresholds: SPEED_T, 'custom.cellOptions': colorText })),
        colOverride('Ping', { unit: 'ms', decimals: 0 }),
      ],
      sortBy: [{ displayName: 'Download', desc: true }],
      desc: 'Averages over the selected time range. One slow server points at that server, not at your connection.',
    }),
  ],
});

// ------------------------------------------------------------ Applications
// Service health from Uptime Kuma, request health from Traefik, and pod
// health from Kubernetes. Namespace filter applies to the workload panels.
const appNs = 'namespace=~"$namespace"';
const applications = dashboard({
  uid: 'applications',
  title: 'Homelab / Applications',
  description: 'Are my apps up, fast and stable: service checks, per-app traffic and errors, restarts, OOM kills, memory headroom, CPU throttling and pressure stalls.',
  tags: ['applications'],
  vars: [variable('namespace', 'Namespace', 'label_values(kube_pod_info, namespace)')],
  panels: [
    row('Right now'),
    stat('Services down', [q('count(monitor_status == 0) or vector(0)')], { w: 4, thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Pods not running', [q(`sum(kube_pod_status_phase{${appNs},phase=~"Pending|Failed|Unknown"}) or vector(0)`)], { w: 4, thresholds: T.zeroGoodWarn, colorMode: 'background' }),
    stat('Restarts (24h)', [q(`sum(increase(kube_pod_container_status_restarts_total{${appNs}}[24h])) or vector(0)`)], { w: 4, decimals: 0, thresholds: STEPS([['green', null], ['orange', 5], ['red', 20]]) }),
    stat('OOM kills (24h)', [q(`sum(increase(container_oom_events_total{${appNs},container!=""}[24h])) or vector(0)`)], { w: 4, decimals: 0, thresholds: T.zeroGood }),
    stat('Near memory limit', [q(`count(max by (namespace, pod, container) (container_memory_working_set_bytes{${appNs},container!="",container!="POD"}) / max by (namespace, pod, container) (kube_pod_container_resource_limits{${appNs},resource="memory"}) > 0.9) or vector(0)`)], { w: 4, thresholds: T.zeroGoodWarn, desc: 'Containers using over 90% of their memory limit.' }),
    stat('App errors (5xx)', [q('(sum(rate(traefik_service_requests_total{code=~"5.."}[5m])) or vector(0)) / sum(rate(traefik_service_requests_total[5m]))')], { w: 4, unit: 'percentunit', thresholds: STEPS([['green', null], ['orange', 0.01], ['red', 0.05]]) }),
    row('Services (Uptime Kuma)'),
    table('Service checks', [
      q('max by (monitor_name, monitor_type) (monitor_status)'),
      q('100 * avg by (monitor_name) (avg_over_time((monitor_status == bool 1)[$__range:5m]))'),
      q('avg by (monitor_name) (avg_over_time(monitor_response_time[$__range]))'),
    ], {
      w: 12, h: 12,
      transformations: mergeTransforms({ monitor_name: 'Service', monitor_type: 'Check', 'Value #A': 'Status', 'Value #B': 'Uptime', 'Value #C': 'Avg response' }),
      overrides: [
        colOverride('Status', { 'custom.cellOptions': colorCell, mappings: [{ type: 'value', options: { 0: { text: 'DOWN', color: 'red', index: 0 }, 1: { text: 'up', color: 'green', index: 1 }, 2: { text: 'pending', color: 'orange', index: 2 }, 3: { text: 'maintenance', color: 'blue', index: 3 } } }] }),
        colOverride('Uptime', { unit: 'percent', decimals: 2, thresholds: STEPS([['red', null], ['orange', 99], ['green', 99.9]]), 'custom.cellOptions': colorText }),
        colOverride('Avg response', { unit: 'ms', decimals: 0 }),
      ],
      sortBy: [{ displayName: 'Uptime', desc: false }],
      desc: 'Uptime over the selected time range. Sorted with the least available first.',
    }),
    stateTimeline('Services with downtime in range', [q('max by (monitor_name) (monitor_status) and on (monitor_name) (min by (monitor_name) (min_over_time(monitor_status[$__range])) < 1)', '{{monitor_name}}')], {
      w: 12, h: 12, noValue: 'No downtime in range',
      mappings: [{ type: 'value', options: { 0: { text: 'down', color: 'red', index: 0 }, 1: { text: 'up', color: 'green', index: 1 }, 2: { text: 'pending', color: 'orange', index: 2 }, 3: { text: 'maintenance', color: 'blue', index: 3 } } }],
      desc: 'Only services that were not up for the whole range.',
    }),
    row('Traffic per app (Traefik)'),
    ts('Requests by app, top 10', [q('topk(10, sum by (backend) (rate(traefik_service_requests_total[$__rate_interval])))', '{{backend}}')], { unit: 'reqps', w: 8, legend: 'list', calcs: [] }),
    ts('Server errors by app', [q('sum by (backend) (rate(traefik_service_requests_total{code=~"5.."}[$__rate_interval])) > 0', '{{backend}}')], { unit: 'reqps', w: 8, bars: true, legend: 'list', calcs: [], noValue: 'No server errors' }),
    ts('p95 latency by app', [q('histogram_quantile(0.95, sum by (backend, le) (rate(traefik_service_request_duration_seconds_bucket{protocol!="websocket"}[10m]))) and on (backend) sum by (backend) (rate(traefik_service_request_duration_seconds_count{protocol!="websocket"}[10m])) > 0', '{{backend}}')], { unit: 's', w: 8, spanNulls: true, legend: 'list', calcs: [], desc: '10-minute window; apps without traffic are left out.' }),
    row('Workloads (namespace filter applies)'),
    table('Pods with problems', [q(`max by (namespace, pod, container, reason) (kube_pod_container_status_waiting_reason{${appNs}} == 1) or max by (namespace, pod, phase) (kube_pod_status_phase{${appNs},phase=~"Pending|Failed|Unknown"} == 1)`)], {
      w: 12, h: 8,
      transformations: mergeTransforms({ namespace: 'Namespace', pod: 'Pod', container: 'Container', reason: 'Waiting reason', phase: 'Phase' }, { hide: ['Value'] }),
      noValue: 'No pods with problems',
    }),
    bargauge('Restarts in range, top 10', [q(`topk(10, sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total{${appNs}}[$__range]))) > 0`, '{{namespace}}/{{pod}}')], { w: 12, h: 8, decimals: 0, thresholds: STEPS([['green', null], ['orange', 3], ['red', 10]]), noValue: 'No restarts' }),
    bargauge('Memory vs limit, top 10', [q(`topk(10, 100 * max by (namespace, pod, container) (container_memory_working_set_bytes{${appNs},container!="",container!="POD"}) / max by (namespace, pod, container) (kube_pod_container_resource_limits{${appNs},resource="memory"}))`, '{{namespace}}/{{pod}} {{container}}')], { w: 8, h: 8, unit: 'percent', min: 0, max: 100, thresholds: T.pct, desc: 'Closest to being OOM-killed.' }),
    bargauge('CPU throttled, top 10', [q(`topk(10, 100 * sum by (namespace, pod, container) (rate(container_cpu_cfs_throttled_periods_total{${appNs},container!=""}[5m])) / sum by (namespace, pod, container) (rate(container_cpu_cfs_periods_total{${appNs},container!=""}[5m]))) > 1`, '{{namespace}}/{{pod}} {{container}}')], { w: 8, h: 8, unit: 'percent', min: 0, max: 100, thresholds: STEPS([['green', null], ['orange', 25], ['red', 50]]), noValue: 'No throttling', desc: 'Share of CPU periods where the container hit its CPU limit and was paused.' }),
    bargauge('Under pressure, top 10', [q(`topk(10, ${['cpu:CPU', 'memory:memory', 'io:disk I/O'].map((r) => { const [m, label] = r.split(':'); return `label_replace(sum by (namespace, pod, container) (rate(container_pressure_${m}_waiting_seconds_total{${appNs},container!="",container!="POD"}[5m])), "resource", "${label}", "", "")`; }).join(' or ')}) > 0.01`, '{{namespace}}/{{pod}} {{container}} · {{resource}}')], { w: 8, h: 8, unit: 'percentunit', min: 0, max: 1, thresholds: STEPS([['green', null], ['orange', 0.1], ['red', 0.25]]), noValue: 'No pressure', desc: 'Share of time at least one of the container’s tasks was waiting for CPU, memory or disk I/O (Linux pressure stall information). Unlike throttling, this also shows contention when no limit is set: a busy node, memory reclaim or a slow disk.' }),
    ts('CPU by namespace', [q(`sum by (namespace) (rate(container_cpu_usage_seconds_total{${appNs},container!="",container!="POD"}[$__rate_interval]))`, '{{namespace}}')], { unit: 'short', w: 12, stack: true, fill: 30, legend: 'list', calcs: [], desc: 'CPU cores used.' }),
    ts('Memory by namespace', [q(`sum by (namespace) (container_memory_working_set_bytes{${appNs},container!="",container!="POD"})`, '{{namespace}}')], { unit: 'bytes', w: 12, stack: true, fill: 30, legend: 'list', calcs: [] }),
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
const PROM_POD = 'namespace="monitoring",pod=~"prometheus-kube-prometheus-stack-prometheus-.*",container="prometheus"';
const monitoring = dashboard({
  uid: 'prometheus-health',
  title: 'Homelab / Monitoring Stack',
  description: 'Is the monitoring itself working: alert delivery and history, Prometheus health and retention, and the log pipeline.',
  tags: ['observability'],
  time: 'now-24h',
  panels: [
    row('Alerts'),
    stat('Critical firing', [q(firing('critical'))], { w: 6, thresholds: T.zeroGood, colorMode: 'background' }),
    stat('Warning firing', [q(firing('warning'))], { w: 6, thresholds: T.zeroGoodWarn, colorMode: 'background' }),
    stat('Robusta', [q('max(kube_deployment_status_replicas_available{namespace="monitoring",deployment="robusta-runner"}) or vector(0)')], { w: 6, mappings: [{ type: 'value', options: { 0: { text: 'DOWN', color: 'red' } } }, { type: 'range', options: { from: 1, to: 100, result: { text: 'Up', color: 'green' } } }], colorMode: 'background', desc: 'Warning and critical alerts reach Discord through Robusta.' }),
    stat('Delivery failures (24h)', [q('(sum(increase(alertmanager_notifications_failed_total[24h])) or vector(0)) + (sum(increase(prometheus_notifications_errors_total[24h])) or vector(0))')], { w: 6, thresholds: T.zeroGood, decimals: 0, desc: 'Failed sends from Alertmanager (to Robusta or Discord) plus Prometheus → Alertmanager errors.' }),
    stateTimeline('Alert history', [q('max by (alertname) (ALERTS{alertstate="firing",alertname!~"Watchdog|InfoInhibitor",severity=~"warning|critical"})', '{{alertname}}')], {
      h: 10, noValue: 'No warning or critical alerts in range', rowHeight: 0.8,
      mappings: [{ type: 'value', options: { 1: { text: 'firing', color: 'orange', index: 0 } } }],
      desc: 'Warning and critical alerts that fired in the range. Long or frequent bars are the ones worth tuning or fixing.',
    }),
    ts('Notifications sent and failed', [q('sum by (integration) (increase(alertmanager_notifications_total{integration=~"webhook|discord"}[$__interval]))', '{{integration}} sent'), q('sum by (integration) (increase(alertmanager_notifications_failed_total{integration=~"webhook|discord"}[$__interval]))', '{{integration}} failed')], { unit: 'short', w: 24, h: 6, bars: true, interval: '10m', legend: 'list', calcs: [], desc: 'webhook = Robusta (then Discord); discord = the direct fallback receiver.' }),
    row('Prometheus'),
    stat('Targets down', [q('count(up == 0) or vector(0)')], { w: 4, thresholds: T.zeroGoodWarn }),
    stat('Active series', [q('max(prometheus_tsdb_head_series)')], { w: 4, thresholds: T.text }),
    stat('Memory vs limit', [q(`max(container_memory_working_set_bytes{${PROM_POD}}) / max(kube_pod_container_resource_limits{${PROM_POD},resource="memory"})`)], { w: 4, unit: 'percentunit', thresholds: STEPS([['green', null], ['orange', 0.75], ['red', 0.9]]) }),
    stat('Days of data kept', [q('(time() - max(prometheus_tsdb_lowest_timestamp_seconds)) / 86400')], { w: 4, decimals: 1, thresholds: STEPS([['red', null], ['orange', 14], ['green', 25]]), desc: 'Retention is 30 days or 20 GiB, whichever is reached first.' }),
    stat('Rule failures (24h)', [q('sum(increase(prometheus_rule_evaluation_failures_total[24h])) or vector(0)')], { w: 4, thresholds: T.zeroGood, decimals: 0 }),
    stat('Config reload', [q('min(prometheus_config_last_reload_successful)')], { w: 4, mappings: [{ type: 'value', options: { 0: { text: 'FAILED', color: 'red' }, 1: { text: 'OK', color: 'green' } } }], colorMode: 'background' }),
    bargauge('Series by job', [q('sort_desc(sum by (job) (scrape_samples_post_metric_relabeling))', '{{job}}')], { w: 12, h: 10, thresholds: T.blue }),
    table('Targets down', [q('up == 0')], { w: 12, h: 10, transformations: mergeTransforms({ job: 'Job', instance: 'Instance', namespace: 'Namespace' }, { hide: ['Value', '__name__', 'endpoint', 'service', 'container', 'prometheus', 'metrics_path', 'pod', 'node'] }), noValue: 'All targets up' }),
    ts('Memory', [q(`max(container_memory_working_set_bytes{${PROM_POD}})`, 'working set'), q(`max(kube_pod_container_resource_limits{${PROM_POD},resource="memory"})`, 'limit')], { unit: 'bytes', w: 12, h: 6, legend: 'list', calcs: [] }),
    ts('Active series', [q('max(prometheus_tsdb_head_series)', 'series')], { w: 12, h: 6, legend: 'list', calcs: [] }),
    row('Logs (Loki and Alloy)'),
    ts('Log lines received and discarded', [q('sum(rate(loki_distributor_lines_received_total[$__rate_interval]))', 'received/s'), q('sum by (reason) (rate(loki_discarded_samples_total[$__rate_interval])) > 0', 'discarded ({{reason}})/s')], { w: 12, h: 6, legend: 'list', calcs: [], desc: 'rate_limited means Loki’s ingestion limit was hit.' }),
    ts('Dropped by Alloy', [q('sum by (node) (rate(loki_write_dropped_entries_total[$__rate_interval])) > 0', '{{node}}')], { w: 12, h: 6, bars: true, legend: 'list', calcs: [], noValue: 'Nothing dropped' }),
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

// ------------------------------------------------------------- Talos System
// Talos's own service logs (machined, kubelet, etcd, containerd, apid, ...)
// and kernel messages. Vector on each node receives them from Talos, sends the
// lines to Loki as job="talos" with node/service/level labels, and exposes
// talos_* counters to Prometheus. The log line itself is JSON with a msg field.
const TALOS_ERR = 'err.*|crit.*|alert|emerg|fatal|panic';
const TALOS_WARN = `warn.*|${TALOS_ERR}`;
const TSEL = '{job="talos", node=~"$node", service=~"$service", service!="kernel"}';
const KSEL = '{job="talos", node=~"$node", service="kernel"}';
const MSG = '| json | line_format "{{.msg}}"';
const tsel = (extra = '') => `node=~"$node"${extra}`;
const talos = dashboard({
  uid: 'talos-system',
  title: 'Homelab / Talos System',
  description: 'What the OS layer on each node is doing: Talos service logs (kubelet, etcd, containerd, machined) and kernel messages, collected by Vector.',
  tags: ['talos', 'logs'],
  vars: [
    LOKI_VAR,
    lokiVar('node', 'Node', 'label_values({job="talos"}, node)'),
    lokiVar('service', 'Service', 'label_values({job="talos", node=~"$node", service!="kernel"}, service)'),
    { name: 'search', label: 'Search text', type: 'textbox', query: '', current: { text: '', value: '' } },
  ],
  annotations: [REBOOT_ANNOTATION],
  time: 'now-24h',
  panels: [
    row('Right now'),
    stat('Kernel storage errors (24h)', [q(`sum(increase(talos_kernel_storage_errors_total{${tsel()}}[24h])) or vector(0)`)], { thresholds: T.zeroGood, decimals: 0, colorMode: 'background', desc: 'Kernel lines about I/O errors, NVMe timeouts or resets, and XFS/ext4 errors. Any is worth a look.' }),
    stat('Hung tasks (24h)', [q(`sum(increase(talos_kernel_hung_tasks_total{${tsel()}}[24h])) or vector(0)`)], { thresholds: T.zeroGoodWarn, decimals: 0, colorMode: 'background', desc: 'A process stuck for over 2 minutes, or a CPU soft lockup. Usually stalled storage.' }),
    stat('Service errors (1h)', [q(`sum(increase(talos_log_lines_total{${tsel(`, service!="kernel", level=~"${TALOS_ERR}"`)}}[1h])) or vector(0)`)], { thresholds: T.zeroGoodWarn, decimals: 0, desc: 'Error-level lines from Talos services. A few are normal; a burst is not.' }),
    stat('Nodes sending logs', [q('count(sum by (node) (increase(talos_log_lines_total[15m])) > 0) or vector(0)')], { thresholds: STEPS([['red', null], ['orange', 1], ['green', 4]]), decimals: 0, desc: 'Nodes whose Talos logs reached Vector in the last 15 minutes. 4 means all of them.' }),
    stat('Vector pods ready', [q('max(kube_daemonset_status_number_ready{namespace="monitoring", daemonset="vector"}) or vector(0)')], { thresholds: STEPS([['red', null], ['orange', 1], ['green', 4]]), decimals: 0, desc: 'One Vector pod per node receives that node’s Talos logs.' }),
    stat('Dropped by Vector (24h)', [q('(sum(increase(vector_buffer_discarded_events_total[24h])) or vector(0)) + (sum(increase(vector_component_discarded_events_total{intentional="false"}[24h])) or vector(0))')], { thresholds: T.zeroGoodWarn, decimals: 0, desc: 'Talos log events Vector failed to deliver, usually because Loki was unreachable. A burst right after Vector restarts is Talos replaying lines Loki already has.' }),
    row('Volume and errors'),
    ts('Log lines by service', [q(`sum by (service) (increase(talos_log_lines_total{${tsel(', service=~"$service|kernel"')}}[$__interval]))`, '{{service}}')], { bars: true, stack: true, fill: 80, interval: '5m', legend: 'list', calcs: [], desc: 'A sudden jump usually means a service is retrying or crash-looping.' }),
    ts('Errors and warnings by node and service', [q(`sum by (node, service) (increase(talos_log_lines_total{${tsel(`, service=~"$service|kernel", level=~"${TALOS_WARN}"`)}}[$__interval])) > 0`, '{{node}} {{service}}')], { bars: true, stack: true, fill: 80, interval: '5m', legend: 'list', calcs: [], noValue: 'No errors or warnings' }),
    ts('Kernel storage errors and hung tasks', [q(`sum by (node) (increase(talos_kernel_storage_errors_total{${tsel()}}[$__interval])) > 0`, '{{node}} storage errors'), q(`sum by (node) (increase(talos_kernel_hung_tasks_total{${tsel()}}[$__interval])) > 0`, '{{node}} hung tasks')], { bars: true, interval: '5m', legend: 'list', calcs: [], noValue: 'None', desc: 'Same matches as the TalosKernelStorageErrors and TalosKernelHungTask alerts.' }),
    bargauge('Noisiest services in range', [lq(`topk(15, sum by (node, service) (count_over_time({job="talos", node=~"$node"} [$__range])))`, '{{node}} {{service}}', true)], { ds: LOKI, w: 12, thresholds: { mode: 'absolute', steps: [{ color: 'blue', value: null }] }, decimals: 0 }),
    row('Kernel'),
    logs('Kernel warnings and errors', `${KSEL.replace('}', `, level=~"${TALOS_WARN}"}`)} |~ "(?i)$search" ${MSG}`, { h: 10, desc: 'Kernel messages at warning level or worse. Open a line for its facility and priority.' }),
    logs('All kernel messages', `${KSEL} |~ "(?i)$search" ${MSG}`, { h: 12 }),
    row('Talos services'),
    logs('Service errors and warnings', `${TSEL.replace('}', `, level=~"${TALOS_WARN}"}`)} |~ "(?i)$search" ${MSG}`, { h: 12 }),
    logs('etcd warnings (zeus)', `{job="talos", service="etcd", level=~"${TALOS_WARN}"} |~ "(?i)$search" ${MSG}`, { h: 8, desc: 'Slow disk syncs ("slow fdatasync", "apply request took too long") show up here before etcd falls over.' }),
    logs('All service logs (node, service and search filters apply)', `${TSEL} |~ "(?i)$search" ${MSG}`, { h: 16 }),
  ],
});

// --------------------------------------------------------------- Right-sizing
// Requests and limits next to what each container actually used over the
// window. Replaces the weekly KRR report: same idea (CPU from a percentile,
// memory from the peak plus a buffer), always current, and the peaks stay
// visible next to the suggestion.
const NS = 'namespace=~"$namespace"';
const CPU_USE = `node_namespace_pod_container:container_cpu_usage_seconds_total:sum_rate5m{${NS},container!=""}`;
const MEM_USE = `node_namespace_pod_container:container_memory_working_set_bytes{${NS},container!=""}`;
// Pods seen in the window (not only running ones), so a rollout does not cut
// the history short. Jobs and CI runners are left out: every run is its own short-lived workload.
const OWNER_WINDOW = `on (namespace, pod) group_left (workload) max by (namespace, pod, workload) (max_over_time(namespace_workload_pod:kube_pod_owner:relabel{${NS},workload_type!~"job|CronJob|EphemeralRunner"}[$window]))`;
const OWNER_NOW = `on (namespace, pod) group_left (workload) max by (namespace, pod, workload) (namespace_workload_pod:kube_pod_owner:relabel{${NS},workload_type!~"job|CronJob|EphemeralRunner"})`;
const LIVE = `and on (namespace, workload) max by (namespace, workload) (namespace_workload_pod:kube_pod_owner:relabel{${NS},workload_type!~"job|CronJob|EphemeralRunner"})`;
const usage = (fn, metric) => `max by (namespace, workload, container) (${fn}(${metric}[$window]) * ${OWNER_WINDOW}) ${LIVE}`;
const p95 = (metric) => `max by (namespace, workload, container) (quantile_over_time(0.95, ${metric}[$window]) * ${OWNER_WINDOW}) ${LIVE}`;
const spec = (kind, resource) => `max by (namespace, workload, container) (kube_pod_container_resource_${kind}{${NS},resource="${resource}"} * ${OWNER_NOW})`;
const CPU_P95 = p95(CPU_USE);
const CPU_PEAK = usage('max_over_time', CPU_USE);
const MEM_P95 = p95(MEM_USE);
const MEM_PEAK = usage('max_over_time', MEM_USE);
const CPU_REQ = spec('requests', 'cpu');
const MEM_REQ = spec('requests', 'memory');
const MEM_LIM = spec('limits', 'memory');
// Same floors as the old KRR settings (--cpu-min 10 --mem-min 100,
// --memory_buffer_percentage 15).
const CPU_SUGGEST = `clamp_min(${CPU_P95}, 0.01)`;
const MEM_SUGGEST = `clamp_min(${MEM_PEAK} * 1.15, 100 * 2^20)`;
const RUNNING_NO_MEM_REQ = 'count(max by (namespace, pod, container) (node_namespace_pod_container:container_memory_working_set_bytes{container!=""}) unless on (namespace, pod, container) kube_pod_container_resource_requests{resource="memory"}) or vector(0)';
const CORES = { unit: 'none', decimals: 2 };
const WINDOW_VAR = {
  name: 'window', label: 'History', type: 'custom', query: '7d,14d,30d',
  current: { text: '14d', value: '14d' },
  options: ['7d', '14d', '30d'].map((v) => ({ text: v, value: v, selected: v === '14d' })),
};
const NS_VAR = variable('namespace', 'Namespace', 'label_values(kube_pod_info, namespace)');
const WL_COLS = { namespace: 'Namespace', workload: 'Workload', container: 'Container' };
const PEAK_T = STEPS([['green', null], ['orange', 0.75], ['red', 0.9]]);
const RESERVED_T = STEPS([['green', null], ['orange', 0.8], ['red', 0.95]]);

const rightSizing = dashboard({
  uid: 'right-sizing',
  title: 'Homelab / Right-sizing',
  description: 'Are requests and limits set sensibly? Reserved vs used per node, containers near their memory limit or with nothing set, and a suggested request and limit for every workload from its usage history.',
  tags: ['applications', 'capacity'],
  time: 'now-1h',
  vars: [NS_VAR, WINDOW_VAR],
  panels: [
    row('Cluster'),
    stat('CPU reserved', [q('sum(kube_pod_container_resource_requests{resource="cpu"}) / sum(kube_node_status_allocatable{resource="cpu"})')], { w: 4, unit: 'percentunit', decimals: 0, thresholds: RESERVED_T, desc: 'Sum of CPU requests as a share of what the nodes can schedule. New pods stop scheduling near 100%, however idle the nodes are.' }),
    stat('CPU used', [q('sum(node_namespace_pod_container:container_cpu_usage_seconds_total:sum_rate5m{container!=""}) / sum(kube_node_status_allocatable{resource="cpu"})')], { w: 4, unit: 'percentunit', decimals: 0, thresholds: T.blue, desc: 'CPU actually in use right now, as a share of schedulable CPU.' }),
    stat('Memory reserved', [q('sum(kube_pod_container_resource_requests{resource="memory"}) / sum(kube_node_status_allocatable{resource="memory"})')], { w: 4, unit: 'percentunit', decimals: 0, thresholds: RESERVED_T }),
    stat('Memory used', [q('sum(node_namespace_pod_container:container_memory_working_set_bytes{container!=""}) / sum(kube_node_status_allocatable{resource="memory"})')], { w: 4, unit: 'percentunit', decimals: 0, thresholds: T.blue }),
    stat('Containers with no requests', [q(RUNNING_NO_MEM_REQ)], { w: 4, thresholds: T.zeroGoodWarn, desc: 'Running containers with no memory request. They schedule anywhere and are the first to be evicted when a node runs short.' }),
    stat('Near memory limit', [q('count(max by (namespace, pod, container) (max_over_time(node_namespace_pod_container:container_memory_working_set_bytes{container!=""}[1d])) / on (namespace, pod, container) max by (namespace, pod, container) (kube_pod_container_resource_limits{resource="memory"}) > 0.9) or vector(0)')], { w: 4, thresholds: T.zeroGood, desc: 'Containers whose memory peaked above 90% of their limit in the last day. Next stop is an OOM kill.' }),
    table('Nodes: reserved vs used', [
      q('sum by (node) (kube_pod_container_resource_requests{resource="cpu"}) / sum by (node) (kube_node_status_allocatable{resource="cpu"})'),
      q('sum by (node) (node_namespace_pod_container:container_cpu_usage_seconds_total:sum_rate5m{container!=""}) / sum by (node) (kube_node_status_allocatable{resource="cpu"})'),
      q('sum by (node) (kube_pod_container_resource_requests{resource="memory"}) / sum by (node) (kube_node_status_allocatable{resource="memory"})'),
      q('sum by (node) (node_namespace_pod_container:container_memory_working_set_bytes{container!=""}) / sum by (node) (kube_node_status_allocatable{resource="memory"})'),
      q('sum by (node) (kube_node_status_allocatable{resource="cpu"})'),
      q('sum by (node) (kube_node_status_allocatable{resource="memory"})'),
    ], {
      h: 6,
      transformations: mergeTransforms({ node: 'Node', 'Value #A': 'CPU reserved', 'Value #B': 'CPU used', 'Value #C': 'Memory reserved', 'Value #D': 'Memory used', 'Value #E': 'CPU (cores)', 'Value #F': 'Memory' }),
      overrides: [
        ...['CPU reserved', 'CPU used', 'Memory reserved', 'Memory used'].map((c) => colOverride(c, { unit: 'percentunit', decimals: 0, min: 0, max: 1, thresholds: RESERVED_T, 'custom.cellOptions': { type: 'gauge', mode: 'basic', valueDisplayMode: 'text' } })),
        colOverride('Memory', { unit: 'bytes' }),
      ],
      desc: 'Reserved is what requests claim; used is actual. Reserved far above used means requests could come down; used above reserved means pods lean on spare capacity they are not guaranteed.',
    }),
    row('Needs attention'),
    table('Memory peak close to the limit', [
      q(`(${MEM_PEAK}) / (${MEM_LIM}) > 0.75`), q(MEM_LIM), q(MEM_PEAK), q(MEM_SUGGEST),
    ], {
      w: 12, h: 9,
      transformations: [
        ...mergeTransforms({ ...WL_COLS, 'Value #A': 'Peak vs limit', 'Value #B': 'Limit', 'Value #C': 'Peak', 'Value #D': 'Suggested limit' }),
        { id: 'filterByValue', options: { type: 'include', match: 'any', filters: [{ fieldName: 'Peak vs limit', config: { id: 'greater', options: { value: 0 } } }] } },
      ],
      overrides: [colOverride('Peak vs limit', { unit: 'percentunit', decimals: 0, thresholds: PEAK_T, 'custom.cellOptions': colorCell }), ...['Limit', 'Peak', 'Suggested limit'].map((c) => colOverride(c, { unit: 'bytes' }))],
      sortBy: [{ displayName: 'Peak vs limit', desc: true }],
      desc: 'Peak memory in the window above 75% of the limit. Raise the limit to at least the suggestion (peak + 15%).',
    }),
    table('No requests set', [
      q(`(${CPU_P95}) unless on (namespace, workload, container) (${CPU_REQ})`),
      q(`(${MEM_P95}) unless on (namespace, workload, container) (${MEM_REQ})`),
      q(`(${CPU_SUGGEST}) unless on (namespace, workload, container) (${CPU_REQ})`),
      q(`(${MEM_SUGGEST}) unless on (namespace, workload, container) (${MEM_REQ})`),
    ], {
      w: 12, h: 9,
      transformations: mergeTransforms({ ...WL_COLS, 'Value #A': 'CPU p95', 'Value #B': 'Memory p95', 'Value #C': 'Suggested CPU', 'Value #D': 'Suggested memory' }),
      overrides: [...['CPU p95', 'Suggested CPU'].map((c) => colOverride(c, CORES)), ...['Memory p95', 'Suggested memory'].map((c) => colOverride(c, { unit: 'bytes' }))],
      sortBy: [{ displayName: 'Memory p95', desc: true }],
      desc: 'Workloads with no CPU or memory request. Start from the suggestion; the biggest ones matter most.',
    }),
    bargauge('Memory reserved but unused', [q(`topk(10, (${MEM_REQ}) - on (namespace, workload, container) (${MEM_PEAK}) > 0)`, '{{namespace}}/{{workload}} {{container}}')], { w: 12, h: 9, unit: 'bytes', thresholds: T.blue, desc: 'Request minus the peak in the window: memory held back from other pods that this one never used.' }),
    bargauge('CPU reserved but unused', [q(`topk(10, (${CPU_REQ}) - on (namespace, workload, container) (${CPU_P95}) > 0)`, '{{namespace}}/{{workload}} {{container}}')], { w: 12, h: 9, ...CORES, thresholds: T.blue, desc: 'Request minus the 95th percentile of usage in the window, in cores.' }),
    row('All workloads'),
    table('Requests, usage and suggestions', [
      q(CPU_REQ), q(CPU_P95), q(CPU_PEAK), q(CPU_SUGGEST),
      q(MEM_REQ), q(MEM_LIM), q(MEM_P95), q(MEM_PEAK), q(MEM_SUGGEST),
      q(`(${MEM_PEAK}) / (${MEM_LIM})`),
    ], {
      h: 18,
      transformations: mergeTransforms(
        { ...WL_COLS, 'Value #A': 'CPU request', 'Value #B': 'CPU p95', 'Value #C': 'CPU peak', 'Value #D': 'Suggested CPU', 'Value #E': 'Mem request', 'Value #F': 'Mem limit', 'Value #G': 'Mem p95', 'Value #H': 'Mem peak', 'Value #I': 'Suggested mem', 'Value #J': 'Peak vs limit' },
        { order: { namespace: 0, workload: 1, container: 2, 'Value #A': 3, 'Value #B': 4, 'Value #C': 5, 'Value #D': 6, 'Value #E': 7, 'Value #F': 8, 'Value #G': 9, 'Value #H': 10, 'Value #I': 11, 'Value #J': 12 } },
      ),
      custom: { filterable: true },
      overrides: [
        ...['CPU request', 'CPU p95', 'CPU peak', 'Suggested CPU'].map((c) => colOverride(c, CORES)),
        ...['Mem request', 'Mem limit', 'Mem p95', 'Mem peak', 'Suggested mem'].map((c) => colOverride(c, { unit: 'bytes' })),
        ...['Suggested CPU', 'Suggested mem'].map((c) => colOverride(c, { 'custom.cellOptions': colorText, color: { mode: 'fixed', fixedColor: 'blue' } })),
        colOverride('Peak vs limit', { unit: 'percentunit', decimals: 0, thresholds: PEAK_T, 'custom.cellOptions': colorText }),
      ],
      sortBy: [{ displayName: 'Mem peak', desc: true }],
      desc: 'Every workload with its current requests and limits next to its usage over the History window. Suggested CPU is the 95th percentile (at least 10m); suggested memory is the peak plus 15% (at least 100Mi), to use as both request and limit. Blank means not set. Only as good as the history: a monthly spike older than the window is invisible.',
    }),
  ],
});

for (const [path, dash] of [
  ['homelab-overview.json', overview],
  ['Hardware/talos-system.json', talos],
  ['Hardware/hardware-thermals.json', hardware],
  ['Hardware/ssd-health.json', ssd],
  ['Network/network-edge.json', network],
  ['Network/internet-speed.json', internet],
  ['Monitoring/prometheus-health.json', monitoring],
  ['Storage/storage-backups.json', storage],
  ['Storage/databases.json', databases],
  ['Applications/applications.json', applications],
  ['Applications/logs.json', logsDash],
  ['Applications/right-sizing.json', rightSizing],
]) {
  writeFileSync(join(ROOT, path), JSON.stringify(dash, null, 2) + '\n');
  console.log(`wrote ${path} (${dash.panels.filter((p) => p.type !== 'row').length} panels)`);
}
