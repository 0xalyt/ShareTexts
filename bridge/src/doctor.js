import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// doctor — the physical-test preflight. Every failure mode the first
// real-phone test can hit is machine-checkable before the phone ever comes
// out of a pocket: wrong Node, unwritable staging, TCP bind blocked,
// multicast unavailable, Windows public-network profile, firewall silent-
// drop, no LAN interface. The test takes seconds; the output is a numbered
// pass/warn/fail list with the exact fix for anything red. Run:
//   node bridge/src/cli.js doctor

function lanIPv4Addresses() {
  const result = [];
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      result.push({ name, address: address.address });
    }
  }
  return result;
}

async function checkTcpBind() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (error) => resolve({ ok: false, detail: error.message }));
    server.listen(0, '0.0.0.0', () => {
      const port = server.address().port;
      server.close(() => resolve({ ok: true, detail: `ephemeral TCP bind succeeded on 0.0.0.0:${port}` }));
    });
  });
}

async function checkMulticast() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const timeout = setTimeout(() => {
      socket.close();
      resolve({ ok: false, detail: 'timed out binding UDP 5353' });
    }, 5000);
    socket.once('error', (error) => {
      clearTimeout(timeout);
      resolve({ ok: false, detail: error.message });
    });
    socket.bind(5353, () => {
      clearTimeout(timeout);
      try {
        socket.addMembership('224.0.0.251');
        socket.close(() => resolve({ ok: true, detail: 'mDNS multicast group 224.0.0.251 joined on UDP 5353' }));
      } catch (error) {
        socket.close(() => resolve({ ok: false, detail: `multicast membership failed: ${error.message}` }));
      }
    });
  });
}

async function windowsNetworkProfile() {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await execFileAsync('powershell', [
      '-NoProfile', '-Command',
      'Get-NetConnectionProfile | Select-Object -Property Name,NetworkCategory,IPv4Connectivity | ConvertTo-Json',
    ], { timeout: 10000 });
    const parsed = JSON.parse(stdout);
    const profiles = Array.isArray(parsed) ? parsed : [parsed];
    return profiles;
  } catch {
    return undefined;
  }
}

async function windowsFirewallState() {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await execFileAsync('powershell', [
      '-NoProfile', '-Command',
      'Get-NetFirewallProfile | Select-Object -Property Name,Enabled | ConvertTo-Json',
    ], { timeout: 10000 });
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return undefined;
  }
}

export async function runDoctor({ stagingDir = path.resolve('received') } = {}) {
  const checks = [];
  const push = (status, name, detail, fix) => checks.push({ status, name, detail, fix });

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 24) push('pass', 'Node.js version', `v${process.versions.node} (need ≥ 24)`);
  else push('fail', 'Node.js version', `v${process.versions.node} is too old`, 'Install Node.js 24 or newer from nodejs.org, then re-run.');

  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    const probe = path.join(stagingDir, `.doctor-probe-${process.pid}`);
    fs.writeFileSync(probe, 'probe');
    fs.unlinkSync(probe);
    push('pass', 'Staging directory writable', stagingDir);
  } catch (error) {
    push('fail', 'Staging directory writable', `${stagingDir}: ${error.message}`, 'Pick a writable folder with --staging-dir or fix permissions.');
  }

  const lanAddresses = lanIPv4Addresses();
  const virtualPattern = /vethernet|hyper-v|wsl|vmware|virtualbox|docker|vethernet/i;
  const virtualInterfaces = lanAddresses.filter(a => virtualPattern.test(a.name));
  const physicalInterfaces = lanAddresses.filter(a => !virtualPattern.test(a.name));
  if (lanAddresses.length > 0) {
    push('pass', 'LAN interfaces', lanAddresses.map(a => `${a.name}: ${a.address}`).join(', '));
    if (virtualInterfaces.length > 0 && physicalInterfaces.length > 0) {
      push('warn', 'Virtual network interfaces present', `${virtualInterfaces.map(a => a.name).join(', ')} alongside physical Wi-Fi — mDNS can advertise on the virtual NIC where no phone will ever look`,
        'If the phone never sees this machine, bind the physical interface explicitly: node bridge/src/cli.js receive --address ' + (physicalInterfaces[0]?.address ?? '<your-wifi-ip>'));
    }
  } else {
    push('fail', 'LAN interfaces', 'no non-loopback IPv4 address found', 'Connect to Wi-Fi. VPN-only interfaces can break mDNS — test with the VPN off first.');
  }

  const tcp = await checkTcpBind();
  push(tcp.ok ? 'pass' : 'fail', 'TCP listener bind', tcp.detail,
    tcp.ok ? undefined : 'Another process or security software is blocking binds. On Windows, allow node.exe through the firewall when prompted.');

  const mdns = await checkMulticast();
  push(mdns.ok ? 'pass' : 'fail', 'mDNS multicast (UDP 5353)', mdns.detail,
    mdns.ok ? undefined : 'Multicast is unavailable. Corporate networks, some VPNs and client-isolated Wi-Fi block it. Test on a normal home network.');

  const profiles = await windowsNetworkProfile();
  if (profiles === null) {
    // not windows — nothing to check
  } else if (profiles === undefined) {
    push('warn', 'Windows network profile', 'could not read the profile (powershell unavailable or refused)',
      'In Settings → Network → your Wi-Fi → make sure the profile is Private, not Public.');
  } else {
    for (const profile of profiles) {
      const category = profile.NetworkCategory;
      const isPublic = category === 'Public' || category === 0;
      const label = typeof category === 'number' ? (category === 0 ? 'Public' : category === 1 ? 'Private' : 'DomainAuthenticated') : category;
      if (isPublic) {
        push('fail', 'Windows network profile', `"${profile.Name}" is PUBLIC — Windows blocks network discovery and most inbound traffic on public networks`,
          'Settings → Network & internet → Wi-Fi → your network → set Network profile type to PRIVATE. This is the #1 cause of "the phone never sees the PC".');
      } else {
        push('pass', 'Windows network profile', `"${profile.Name}" is ${label} — discovery can work`);
      }
    }
  }

  const firewall = await windowsFirewallState();
  if (firewall === null) {
    // not windows
  } else if (firewall === undefined) {
    push('warn', 'Windows firewall', 'could not read firewall state', 'If the phone never connects, allow node.exe in Windows Defender Firewall.');
  } else {
    const enabled = firewall.filter(f => f.Enabled).map(f => f.Name);
    if (enabled.length > 0) {
      push('warn', 'Windows firewall', `active profiles: ${enabled.join(', ')} — the first inbound connection may trigger an allow prompt`,
        'If Windows asks whether node.exe may accept connections, choose ALLOW on private networks. No prompt + silent drop = create an inbound allow rule for node.exe TCP.');
    } else {
      push('pass', 'Windows firewall', 'firewall disabled on all profiles — inbound will not be blocked');
    }
  }

  return { checks };
}

export function formatDoctorReport({ checks }) {
  const lines = [];
  let failures = 0;
  let warnings = 0;
  const icon = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' };
  for (const [index, check] of checks.entries()) {
    if (check.status === 'fail') failures += 1;
    if (check.status === 'warn') warnings += 1;
    lines.push(`${index + 1}. [${icon[check.status]}] ${check.name}: ${check.detail}`);
    if (check.fix) lines.push(`      fix: ${check.fix}`);
  }
  lines.push('');
  if (failures > 0) lines.push(`${failures} check(s) must be fixed before the phone can see this machine.`);
  else if (warnings > 0) lines.push(`preflight passed with ${warnings} warning(s) — read them before testing; they are the likely failure points.`);
  else lines.push('preflight clean — this machine is ready for the physical Quick Share test.');
  return lines.join('\n');
}
