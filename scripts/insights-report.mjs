#!/usr/bin/env node
/**
 * Print a human-readable private usage insights report from GET /metrics.
 *
 * Usage:
 *   npm run insights
 *   METRICS_URL=https://sharetext-signaling.alighttt.workers.dev/metrics METRICS_TOKEN=... npm run insights
 */
const url = process.env.METRICS_URL || 'http://127.0.0.1:8787/metrics';
const token = process.env.METRICS_TOKEN || '';

const headers = token ? { Authorization: `Bearer ${token}` } : {};
const res = await fetch(url, { headers }).catch((err) => {
  console.error(`Could not reach ${url}: ${err?.message ?? err}`);
  process.exit(1);
});

if (!res.ok) {
  console.error(`GET ${url} returned HTTP ${res.status}`);
  process.exit(1);
}

const data = await res.json();
const ins = data.insights;
if (!ins) {
  console.log('No insights summary returned yet (older Worker or empty metrics).');
  console.log(JSON.stringify(data.totals ?? {}, null, 2));
  process.exit(0);
}

const fmtPct = (v) => (v == null ? 'n/a' : `${v}%`);

console.log(`ShareTexts Private Usage Insights (${data.service ?? 'metrics'})`);
console.log(`Generated: ${data.generated_at ?? 'now'}  |  Retention: ${data.retention_hours ?? 'session'}h`);
console.log('');
console.log('Visits & Bounce');
console.log(`  Page views:     ${ins.views}`);
console.log(`  Visits ended:   ${ins.visits.total}  (mobile: ${ins.viewport.mobile}, desktop: ${ins.viewport.desktop})`);
console.log(`  Bounce:         ${ins.visits.bounce} (${fmtPct(ins.visits.bounce_rate_pct)})`);
console.log(`  Engaged browse: ${ins.visits.engaged_browse}`);
console.log(`  Engaged action: ${ins.visits.engaged_action} (${fmtPct(ins.visits.action_rate_pct)})`);
console.log('');
console.log('Click-Through Rate (taps / page views)');
console.log(`  Core actions:   ${fmtPct(ins.ctr_pct.core_actions)}  (send ${ins.taps.send} / ${fmtPct(ins.ctr_pct.send)}, receive ${ins.taps.receive} / ${fmtPct(ins.ctr_pct.receive)}, nearby ${ins.taps.nearby}, space ${ins.taps.space}, hop ${ins.taps.hop})`);
console.log(`  Other taps:     docs ${ins.taps.docs}, privacy ${ins.taps.privacy}, faq ${ins.taps.faq}, rating ${ins.taps.rating}, install ${ins.taps.install}, hero_film ${ins.taps.hero_film}, qr_copy ${ins.taps.qr_copy}, saved ${ins.taps.saved}, settings ${ins.taps.settings}`);
console.log('');
console.log('Landing Vertical Heatmap & Scroll Depth');
console.log(`  Tap bands:      hero ${ins.heatmap_zones.hero} | upper ${ins.heatmap_zones.upper} | lower ${ins.heatmap_zones.lower} | footer ${ins.heatmap_zones.footer}`);
console.log(`  Scroll depth:   25% ${ins.scroll_depth.p25} | 50% ${ins.scroll_depth.p50} | 75% ${ins.scroll_depth.p75} | 100% ${ins.scroll_depth.p100}`);
console.log('');
console.log('Pairing Funnel & Drop-offs');
console.log(`  Rooms created:  ${ins.funnel.rooms_created ?? ins.funnel.code_shown}  ->  Joined: ${ins.funnel.joins_succeeded ?? ins.funnel.connected} (${fmtPct(ins.funnel.connect_rate_pct)})  ->  First item received: ${ins.funnel.first_item_received ?? ins.funnel.transfer_completed} (${fmtPct(ins.funnel.transfer_rate_pct)})`);
console.log(`  File transfers: ${ins.funnel.transfer_completed} completed, ${ins.funnel.transfer_failed} failed  (code_shown ${ins.funnel.code_shown}, connected devices ${ins.funnel.connected})`);
console.log(`  Drop-offs:      send_waiting ${ins.funnel.drop_send_waiting} | receive_code ${ins.funnel.drop_receive_code} | connected_idle ${ins.funnel.drop_connected_idle}`);
console.log('');
console.log('Friction & Confusion Signals');
console.log(`  Dead taps:      ${ins.friction.dead_tap}`);
console.log(`  Rage taps:      ${ins.friction.rage_tap}`);
console.log(`  Code errors:    ${ins.friction.code_error}`);
console.log(`  Quick backs:    ${ins.friction.quick_back}`);
