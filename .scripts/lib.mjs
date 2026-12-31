// Small helpers for building classic Grafana dashboard JSON (schemaVersion 39).
// Panels are laid out left-to-right in a 24-column grid; a row() starts a new line.

export const DS = { type: 'prometheus', uid: '${datasource}' };
export const LOKI = { type: 'loki', uid: '${loki}' };

// Map node-exporter's instance (IP:port) to the host name.
// max by() collapses duplicate node_uname_info series (pod restarts, label
// changes) that would otherwise break the join over a time range.
export const UNAME = 'on (instance) group_left (nodename) max by (instance, nodename) (node_uname_info)';
export const unameFor = (filter = 'nodename=~"$node"') => `on (instance) group_left (nodename) max by (instance, nodename) (node_uname_info{${filter}})`;
// Copy a "node" label into "nodename" so all host panels share one key.
export const asNodename = (expr) => `label_replace(${expr}, "nodename", "$1", "node", "(.+)")`;

export const SATA_WEAR = 'smartctl_device_attribute{attribute_value_type="value",attribute_name=~"Wear_Leveling_Count|SSD_Life_Left|Percent_Lifetime_Remain|Media_Wearout_Indicator"}';
export const WEAR_USED = `(max by (node, device) (smartctl_device_percentage_used) or max by (node, device) (100 - ${SATA_WEAR}))`;

export function target(expr, legend = '', opts = {}) {
  return {
    refId: opts.refId,
    expr,
    legendFormat: legend,
    instant: !!opts.instant,
    range: !opts.instant,
    format: opts.table ? 'table' : 'time_series',
    editorMode: 'code',
    ...(opts.interval ? { interval: opts.interval } : {}),
  };
}

const steps = (list) => ({ mode: 'absolute', steps: list.map(([color, value]) => ({ color, value })) });
export const T = {
  blue: steps([['blue', null]]),
  text: steps([['text', null]]),
  zeroGood: steps([['green', null], ['red', 1]]),
  zeroGoodWarn: steps([['green', null], ['orange', 1]]),
  pct: steps([['green', null], ['orange', 75], ['red', 90]]),
  temp: steps([['green', null], ['orange', 70], ['red', 85]]),
  wear: steps([['green', null], ['orange', 50], ['red', 80]]),
  up: steps([['red', null], ['green', 1]]),
};

function base(type, title, targets, o) {
  targets.forEach((t, i) => { t.refId = t.refId || String.fromCharCode(65 + i); });
  return {
    type,
    title,
    description: o.desc || '',
    datasource: o.ds || DS,
    gridPos: { w: o.w || 6, h: o.h || 8 },
    targets,
    fieldConfig: {
      defaults: {
        unit: o.unit || 'short',
        decimals: o.decimals,
        min: o.min,
        max: o.max,
        noValue: o.noValue || 'No data',
        color: o.color || { mode: o.thresholds ? 'thresholds' : 'palette-classic' },
        thresholds: o.thresholds || T.blue,
        mappings: o.mappings || [],
        custom: o.custom || {},
      },
      overrides: o.overrides || [],
    },
    transformations: o.transformations || [],
    ...(o.interval ? { interval: o.interval } : {}),
    options: o.options || {},
    links: o.links || [],
  };
}

export function stat(title, targets, o = {}) {
  targets.forEach((t) => { t.instant = true; t.range = false; });
  return base('stat', title, targets, {
    w: 4, h: 4, thresholds: T.blue, ...o,
    options: {
      colorMode: o.colorMode || 'value',
      graphMode: 'none',
      textMode: o.textMode || 'auto',
      justifyMode: 'auto',
      wideLayout: true,
      reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
      orientation: 'auto',
      ...(o.options || {}),
    },
  });
}

export function ts(title, targets, o = {}) {
  return base('timeseries', title, targets, {
    w: 12, h: 8, ...o,
    color: o.color || { mode: 'palette-classic' },
    custom: {
      drawStyle: o.bars ? 'bars' : 'line',
      lineInterpolation: o.stepped ? 'stepAfter' : 'smooth',
      lineWidth: 2,
      fillOpacity: o.fill ?? 10,
      showPoints: 'never',
      spanNulls: o.spanNulls ?? false,
      stacking: { mode: o.stack ? 'normal' : 'none', group: 'A' },
      axisBorderShow: false,
      thresholdsStyle: { mode: o.thresholdLines ? 'line+area' : 'off' },
      ...(o.customExtra || {}),
    },
    options: {
      legend: { displayMode: o.legend || 'table', placement: 'bottom', calcs: o.calcs || ['lastNotNull', 'max'], showLegend: true },
      tooltip: { mode: 'multi', sort: 'desc' },
    },
  });
}

export function bargauge(title, targets, o = {}) {
  targets.forEach((t) => { t.instant = true; t.range = false; });
  return base('bargauge', title, targets, {
    w: 8, h: 8, ...o,
    options: {
      displayMode: 'gradient', orientation: 'horizontal', showUnfilled: true, valueMode: 'color',
      namePlacement: 'left', sizing: 'auto', minVizHeight: 16, maxVizHeight: 24,
      reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
    },
  });
}

export function table(title, targets, o = {}) {
  targets.forEach((t) => { t.instant = true; t.range = false; t.format = 'table'; });
  // Table cells inherit noValue, so keep it blank; an empty table shows Grafana's own "No data".
  return base('table', title, targets, {
    w: 24, h: 8, ...o, noValue: ' ',
    custom: { align: 'auto', cellOptions: { type: 'auto' }, filterable: false, ...(o.custom || {}) },
    options: { showHeader: true, cellHeight: 'sm', footer: { show: false, reducer: ['sum'], fields: '' }, sortBy: o.sortBy || [] },
  });
}

// Merge several instant table queries on their shared labels, hide noise and
// rename the "Value #X" columns.
export function mergeTransforms(rename, { hide = [], order } = {}) {
  const excludeByName = { Time: true };
  for (const h of hide) excludeByName[h] = true;
  return [
    { id: 'merge', options: {} },
    { id: 'organize', options: { excludeByName, renameByName: rename, ...(order ? { indexByName: order } : {}) } },
  ];
}

// Grafana colours a column by its thresholds only when the colour mode says so.
export const colOverride = (name, props) => ({
  matcher: { id: 'byName', options: name },
  properties: Object.entries(props.thresholds ? { color: { mode: 'thresholds' }, ...props } : props).map(([id, value]) => ({ id, value })),
});
export const colorCell = { type: 'color-background', mode: 'basic' };
export const colorText = { type: 'color-text' };

export function logs(title, expr, o = {}) {
  return {
    type: 'logs', title, description: o.desc || '', datasource: LOKI,
    gridPos: { w: o.w || 24, h: o.h || 14 },
    targets: [{ refId: 'A', expr, queryType: 'range', editorMode: 'code' }],
    options: { showTime: true, wrapLogMessage: true, prettifyLogMessage: false, enableLogDetails: true, dedupStrategy: 'none', sortOrder: 'Descending' },
  };
}

export const LOKI_VAR = {
  name: 'loki', label: 'Loki', type: 'datasource', query: 'loki', current: {}, refresh: 1,
};

// One row per series, coloured by value over time (service up/down, alert states).
export function stateTimeline(title, targets, o = {}) {
  return base('state-timeline', title, targets, {
    w: 24, h: 10, ...o,
    custom: { fillOpacity: 85, lineWidth: 0, ...(o.custom || {}) },
    options: {
      showValue: 'never', rowHeight: o.rowHeight ?? 0.85, mergeValues: true, alignValue: 'left',
      legend: { showLegend: false }, tooltip: { mode: 'single', sort: 'none' },
    },
  });
}

export const row = (title) => ({ type: 'row', title, collapsed: false, panels: [], gridPos: { w: 24, h: 1 } });
export const text = (title, content, o = {}) => ({
  type: 'text', title, gridPos: { w: o.w || 24, h: o.h || 3 }, options: { mode: 'markdown', content },
});

export function variable(name, label, query, o = {}) {
  return {
    name, label, type: 'query', datasource: DS, query, definition: query,
    multi: o.multi ?? true, includeAll: o.includeAll ?? true, allValue: '.*',
    current: { text: 'All', value: '$__all' }, refresh: 2, sort: 1, ...(o.extra || {}),
  };
}

const DATASOURCE_VAR = {
  name: 'datasource', label: 'Prometheus', type: 'datasource', query: 'prometheus',
  current: { text: 'Prometheus', value: 'prometheus' }, refresh: 1,
};

export const LINKS = [
  ['Overview', 'homelab-overview'],
  ['Applications', 'applications'],
  ['Right-sizing', 'right-sizing'],
  ['Hardware', 'hardware-thermals'],
  ['SSD Health', 'ssd-health'],
  ['Storage & Backups', 'storage-backups'],
  ['Network & Edge', 'network-edge'],
  ['Internet Speed', 'internet-speed'],
  ['Databases', 'databases'],
  ['Logs', 'logs'],
  ['Talos System', 'talos-system'],
  ['Monitoring Stack', 'prometheus-health'],
].map(([title, uid]) => ({ title, url: `/d/${uid}`, type: 'link', targetBlank: false, includeVars: false, keepTime: true }));

export const REBOOT_ANNOTATION = {
  name: 'Node reboots', datasource: DS, enable: true, iconColor: 'orange',
  expr: 'changes((max by (instance) (node_boot_time_seconds{job="node-exporter"}))[5m:1m]) > 0', step: '60s',
  titleFormat: 'Reboot', textFormat: '{{instance}} booted', useValueForTime: false,
};

export function dashboard({ uid, title, description, tags, vars = [], panels, annotations = [], time = 'now-6h', refresh = '1m', hidePrometheus = false }) {
  // Flow layout.
  let x = 0, y = 0, rowH = 0, id = 1;
  for (const p of panels) {
    p.id = id++;
    const { w, h } = p.gridPos;
    if (p.type === 'row') {
      if (x > 0) { y += rowH; }
      p.gridPos = { x: 0, y, w: 24, h: 1 };
      y += 1; x = 0; rowH = 0;
      continue;
    }
    if (x + w > 24) { y += rowH; x = 0; rowH = 0; }
    p.gridPos = { x, y, w, h };
    x += w; rowH = Math.max(rowH, h);
  }
  return {
    id: null, uid, title, description, tags: ['homelab', ...tags],
    timezone: 'browser', schemaVersion: 39, version: 1, editable: true, graphTooltip: 1,
    refresh, time: { from: time, to: 'now' }, timepicker: {},
    links: LINKS.filter((l) => !l.url.endsWith(`/${uid}`)),
    annotations: {
      list: [
        { builtIn: 1, datasource: { type: 'grafana', uid: '-- Grafana --' }, enable: true, hide: true, iconColor: 'rgba(0, 211, 255, 1)', name: 'Annotations & Alerts', type: 'dashboard' },
        ...annotations,
      ],
    },
    templating: { list: [hidePrometheus ? { ...DATASOURCE_VAR, hide: 2 } : DATASOURCE_VAR, ...vars] },
    panels,
  };
}
