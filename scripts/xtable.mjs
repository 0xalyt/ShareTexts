#!/usr/bin/env node
/**
 * xtable — the comparison-image generator, productionized.
 *
 * Origin: audit/tmp/xtable.html + _shot.cjs (hand-built, verified honest).
 * This version is data-driven so the table is regenerated from ROWS — when
 * the product truth changes, the image changes in the same commit, and the
 * launch assets can never drift from reality.
 *
 * Truth discipline (Master Program §3): every cell must survive hostile
 * scrutiny. Post-Circuit corrections vs the original hand-built table:
 *   - live rooms ARE end-to-end encrypted — the relay is architecturally
 *     blind since Circuit Phase B (December 2026), proven by
 *     scripts/verify-relay-blindness.mjs on every build.
 *   - Temporary Spaces retention is up to 30 days, not 7 (PROTOCOL.md).
 *
 * Run: node scripts/xtable.mjs
 * Output: docs/launch/sharetexts-comparison.png (+ .html for inspection)
 */
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const COMPETITORS = ['AirDrop', 'LocalSend', 'PairDrop', 'WeTransfer'];

// value: [sharetexts, airdrop, localsend, pairdrop, wetransfer]
// tone:  'yes' strong-positive, 'no' negative/muted, '' neutral
const ROWS = [
  {
    crit: 'Account needed', detail: 'Sign-up before first send',
    values: [['None', 'yes'], ['None', ''], ['None', ''], ['None', ''], ['Email', 'no']],
  },
  {
    crit: 'Install needed', detail: 'App or extension',
    values: [['None', 'yes'], ['Built in', ''], ['App', 'no'], ['None', ''], ['None', '']],
  },
  {
    crit: 'Works across networks', detail: 'No shared Wi-Fi needed',
    values: [['Yes', 'yes'], ['No', 'no'], ['No', 'no'], ['Yes', 'yes'], ['Yes', 'yes']],
  },
  {
    crit: 'Finds nearby devices', detail: 'Same network, automatic',
    values: [['Yes', 'yes'], ['Yes', 'yes'], ['Yes', 'yes'], ['Yes', 'yes'], ['No', 'no']],
  },
  {
    crit: 'End-to-end encrypted', detail: 'The server cannot read what it forwards — by design, not by promise',
    values: [['Yes — blind relay', 'yes'], ['Yes', 'yes'], ['Yes', 'yes'], ['Yes', 'yes'], ['No', 'no']],
  },
  {
    crit: 'Encrypted fallback when direct fails', detail: 'Relayed across networks without losing end-to-end',
    values: [['Yes', 'yes'], ['No fallback', 'no'], ['No fallback', 'no'], ['No fallback', 'no'], ['n/a — cloud only', 'no']],
  },
  {
    crit: 'Direct device-to-device', detail: 'Bytes cross without a server when possible',
    values: [['WebRTC P2P', 'yes'], ['Yes', 'yes'], ['Yes', 'yes'], ['WebRTC P2P', 'yes'], ['Cloud upload', 'no']],
  },
  {
    crit: 'Files larger than browser memory', detail: 'Streams to disk mid-transfer — 520 MiB byte-verified',
    values: [['Yes', 'yes'], ['Yes', 'yes'], ['Yes', 'yes'], ['Not documented', 'no'], ['Yes', 'yes']],
  },
  {
    crit: 'Platform reach', detail: 'Where it runs',
    values: [['Any browser', 'yes'], ['Apple only', 'no'], ['Apps + web', ''], ['Any browser', ''], ['Any browser', '']],
  },
  {
    crit: 'Left on a server', detail: 'After a live transfer ends',
    values: [['0', 'yes'], ['0', ''], ['0', ''], ['0', ''], ['Days', 'no']],
  },
  {
    crit: 'Send now, pick up later', detail: 'Temporary Spaces, up to 30 days',
    values: [['Yes', 'yes'], ['No', 'no'], ['No', 'no'], ['No', 'no'], ['Partial', '']],
  },
  {
    crit: 'Rooms that survive disconnects', detail: 'Screen lock, network switch — rejoin anytime',
    values: [['Yes', 'yes'], ['No', 'no'], ['No', 'no'], ['No', 'no'], ['No', 'no']],
  },
  {
    crit: 'Receives from Android Quick Share', detail: 'Native share sheet straight to the browser',
    values: [['Beta', ''], ['No', 'no'], ['No', 'no'], ['No', 'no'], ['No', 'no']],
  },
  {
    crit: 'Cost', detail: 'Entry tier, per month',
    values: [['Free', 'yes'], ['Free', ''], ['Free', ''], ['Free', ''], ['Free / $12', 'no']],
  },
];

const LOSSES = [
  'Temporary Spaces keep files on our server for up to 30 days. That is the point of the feature — and we say it on the tin.',
  'AirDrop is still faster when everyone is Apple. Nothing to install beats nothing to open.',
  'Live rooms need both browsers open at the same time. Send-now-pick-up-later is what Spaces is for — see row one.',
];

const date = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

const cell = ([text, tone], isSt) =>
  `<td class="${isSt ? 'st stcol' : 'v'} ${tone}">${text}</td>`;

const rowsHtml = ROWS.map(row =>
  `<tr><td class="crit"><b>${row.crit}</b>${row.detail}</td>${cell(row.values[0], true)}${row.values.slice(1).map(v => cell(v, false)).join('')}</tr>`
).join('\n');

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;background:#FBFAF7;font-family:'Segoe UI',system-ui,-apple-system,sans-serif;color:#1a1a18;padding:56px 64px 40px}
.top{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e6e2d9;padding-bottom:20px;margin-bottom:36px}
.brand{display:flex;align-items:center;gap:12px}
.mark{width:30px;height:30px;border-radius:8px;background:linear-gradient(135deg,#F4801F,#E85A10);display:flex;align-items:center;justify-content:center}
.mark svg{width:18px;height:18px}
.brandname{font-size:17px;font-weight:600;letter-spacing:.01em}
.date{font-size:12.5px;color:#8a867d}
h1{font-size:34px;font-weight:650;letter-spacing:-.02em;margin-bottom:10px}
.sub{font-size:14.5px;color:#6b6760;margin-bottom:34px}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th,td{text-align:left;padding:11px 14px;border-bottom:1px solid #edeae2}
th{font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:#8a867d;font-weight:600}
td.crit{color:#6b6760;font-size:12.5px;width:230px}
td.crit b{display:block;color:#1a1a18;font-size:13.5px;font-weight:600;margin-bottom:1px}
td.v{color:#4c4841}
td.st{font-weight:600;color:#E85A10;font-weight:700}
.stcol{background:rgba(232,90,16,.08);border-left:1.5px solid rgba(232,90,16,.35);border-right:1.5px solid rgba(232,90,16,.35)}
th.stcol{background:#E85A10;color:#fff !important;border-radius:8px 8px 0 0;border-top:none;padding:14px 14px;font-size:12px}
.yes{color:#1a1a18;font-weight:600}
.no{color:#a09c93}
tr:last-child td{border-bottom:none}
.lose{margin-top:44px}
.lose h2{font-size:19px;font-weight:650;letter-spacing:-.01em;margin-bottom:6px}
.lose .sub{font-size:13px;margin-bottom:18px}
ul{list-style:none}
li{font-size:13.5px;color:#4c4841;padding:8px 0 8px 22px;position:relative;border-bottom:1px solid #edeae2}
li:before{content:"";position:absolute;left:2px;top:15px;width:7px;height:7px;border-radius:2px;background:rgba(232,90,16,.45)}
.foot{margin-top:40px;padding-top:18px;border-top:1px solid #e6e2d9;display:flex;justify-content:space-between;font-size:11px;color:#a09c93}
.method{margin-top:26px;font-size:11.5px;color:#8a867d;line-height:1.65;max-width:640px}
.method b{color:#6b6760}
</style></head><body>
<div class="top"><div class="brand"><div class="mark"><svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="13" r="2.6" fill="white" stroke="none"/><path d="M12 15.6V21"/><path d="M8.2 10.3a5.4 5.4 0 0 1 7.6 0"/><path d="M5.6 7.7a9.2 9.2 0 0 1 12.8 0"/></svg></div><span class="brandname">ShareTexts</span></div><span class="date">${date}</span></div>
<h1>One tool wins every row that matters.</h1>
<p class="sub">Five ways to move files between your own devices, on the facts. No scores invented — the rows speak, and three of them belong to ShareTexts alone.</p>
<table>
<tr><th></th><th class="stcol">ShareTexts</th>${COMPETITORS.map(c => `<th>${c}</th>`).join('')}</tr>
${rowsHtml}
</table>
<div class="lose"><h2>Where we lose. Yes, really.</h2><p class="sub">No other tool in this table publishes rows like these. We do, because you deserve the whole picture.</p>
<ul>${LOSSES.map(l => `<li>${l}</li>`).join('')}</ul></div>
<p class="method"><b>Method.</b> Compiled from published vendor documentation and our own protocol docs, regenerated from data in the repository — the table cannot drift from the product because it is built by the same commit that ships the product. End-to-end encryption verified by an automated relay-blindness proof on every build. No scores, no totals — the cells speak for themselves. Sources: sharetexts.online · Apple Platform Security · localsend.org · PairDrop project documentation · WeTransfer help centre. Corrections welcome, and credited.</p>
<div class="foot"><span>Compiled by ShareTexts</span><span>sharetexts.online</span></div>
</body></html>`;

writeFileSync('docs/launch/xtable.html', html);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 1200 }, deviceScaleFactor: 2 });
await page.goto('file://' + new globalThis.URL('../docs/launch/xtable.html', import.meta.url).pathname);
await page.waitForTimeout(600);
await page.screenshot({ path: 'docs/launch/sharetexts-comparison.png', fullPage: true });
await browser.close();
console.log('xtable regenerated: docs/launch/sharetexts-comparison.png (+ .html)');
