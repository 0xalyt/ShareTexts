#!/usr/bin/env node
/**
 * Build the downloadable Quick Share helper bundle.
 *
 * The bundle is deliberately boring: the zero-dependency bridge source, one
 * double-clickable starter per desktop OS, a stopper, and a README. The
 * starters bootstrap a verified official Node runtime only when the computer
 * does not already have a supported Node 24+ runtime. Nobody is asked to type
 * a command.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_VERSION = '24.24.0';

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date(0)) {
  const year = Math.max(1980, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

function concat(parts) {
  return Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
}

function makeZip(entries) {
  const files = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name.replace(/^\/+/, ''), 'utf8');
    if (entry.name.includes('..') || entry.name.includes('\\')) throw new Error(`unsafe zip path ${entry.name}`);
    const data = Buffer.isBuffer(entry.body) ? entry.body : Buffer.from(entry.body, 'utf8');
    const crc = crc32(data);
    const { time, date } = dosDateTime();
    const mode = entry.executable ? 0o100755 : 0o100644;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    files.push(local, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE((mode << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, name);
    offset += local.length + name.length + data.length;
  }
  const centralStart = offset;
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  return concat([...files, ...central, end]);
}

const unixStart = `#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PID_FILE="$ROOT/helper.pid"
LOG_FILE="$ROOT/helper.log"
helper_running() {
  [ -f "$PID_FILE" ] || return 1
  PID=$(cat "$PID_FILE")
  kill -0 "$PID" 2>/dev/null || return 1
  ps -p "$PID" -o command= 2>/dev/null | grep -F "$ROOT/bridge/src/cli.js" >/dev/null 2>&1
}
if helper_running; then
  echo "ShareTexts Quick Share Helper is already running."
  exit 0
fi
rm -f "$PID_FILE"

NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  if [ "$NODE_MAJOR" -ge 24 ]; then NODE_BIN=$(command -v node); fi
fi

if [ -z "$NODE_BIN" ]; then
  SYSTEM=$(uname -s)
  MACHINE=$(uname -m)
  case "$SYSTEM" in
    Darwin) PLATFORM=darwin ;;
    Linux) PLATFORM=linux ;;
    *) echo "This starter supports macOS and Linux. Use the Windows starter on Windows." >&2; exit 1 ;;
  esac
  case "$MACHINE" in
    x86_64|amd64) ARCH=x64 ;;
    arm64|aarch64) ARCH=arm64 ;;
    *) echo "This computer's processor ($MACHINE) is not supported by the automatic runtime download." >&2; exit 1 ;;
  esac
  ASSET="node-v${NODE_VERSION}-$PLATFORM-$ARCH.tar.gz"
  RUNTIME_DIR="$ROOT/.runtime/node-v${NODE_VERSION}-$PLATFORM-$ARCH"
  NODE_BIN="$RUNTIME_DIR/bin/node"
  if [ ! -x "$NODE_BIN" ]; then
    mkdir -p "$ROOT/.runtime" "$ROOT/.download"
    echo "Preparing the helper runtime. This happens once."
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/$ASSET" -o "$ROOT/.download/$ASSET"
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" -o "$ROOT/.download/SHASUMS256.txt"
    EXPECTED=$(awk -v file="$ASSET" '$2 == file { print $1 }' "$ROOT/.download/SHASUMS256.txt")
    if command -v sha256sum >/dev/null 2>&1; then
      ACTUAL=$(sha256sum "$ROOT/.download/$ASSET" | awk '{ print $1 }')
    else
      ACTUAL=$(shasum -a 256 "$ROOT/.download/$ASSET" | awk '{ print $1 }')
    fi
    if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then
      echo "The helper runtime download did not match its checksum. Nothing was started." >&2
      exit 1
    fi
    tar -xzf "$ROOT/.download/$ASSET" -C "$ROOT/.runtime"
    rm -rf "$ROOT/.download"
  fi
fi

nohup "$NODE_BIN" "$ROOT/bridge/src/cli.js" receive --control --staging-dir "$ROOT/received" >>"$LOG_FILE" 2>&1 &
echo $! >"$PID_FILE"
echo "ShareTexts Quick Share Helper is running. Return to ShareTexts in your browser."
`;

const unixStop = `#!/bin/sh
PID_FILE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/helper.pid"
if [ -f "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE")
  if ps -p "$PID" -o command= 2>/dev/null | grep -F 'bridge/src/cli.js' >/dev/null 2>&1; then
    kill "$PID" 2>/dev/null || true
    # A double-click stopper must not report success while the old helper can
    # still answer the browser for another moment. Wait for the process to
    # disappear; there is no child wait because the starter deliberately
    # daemonized it with nohup.
    I=0
    while [ "$I" -lt 50 ]; do
      if ! ps -p "$PID" -o command= 2>/dev/null | grep -F 'bridge/src/cli.js' >/dev/null 2>&1; then break; fi
      I=$((I + 1))
      sleep 0.1
    done
  fi
  rm -f "$PID_FILE"
fi
echo "ShareTexts Quick Share Helper is stopped."
`;

const windowsCmd = `@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start ShareTexts Quick Share Helper.ps1"
`;

const windowsPs1 = `$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $root 'helper.pid'
$outLog = Join-Path $root 'helper.out.log'
$errorLog = Join-Path $root 'helper.error.log'
function Test-HelperProcess($id) {
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
  return $null -ne $process -and $process.CommandLine -match 'bridge[/\\]src[/\\]cli\.js'
}
if ((Test-Path $pidFile) -and (Test-HelperProcess ([int](Get-Content $pidFile)))) {
  Write-Host 'ShareTexts Quick Share Helper is already running.'
  exit 0
}
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
$nodeBin = $null
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCommand) {
  $major = 0
  try { $major = [int](& $nodeCommand.Source -p 'process.versions.node.split(".")[0]') } catch {}
  if ($major -ge 24) { $nodeBin = $nodeCommand.Source }
}
if (-not $nodeBin) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $asset = "node-v${NODE_VERSION}-win-$arch.zip"
  $runtimeRoot = Join-Path $root '.runtime'
  $runtimeDir = Join-Path $runtimeRoot ("node-v${NODE_VERSION}-win-" + $arch)
  $nodeBin = Join-Path $runtimeDir 'node.exe'
  if (-not (Test-Path $nodeBin)) {
    New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
    $download = Join-Path $runtimeRoot $asset
    Write-Host 'Preparing the helper runtime. This happens once.'
    Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v${NODE_VERSION}/$asset" -OutFile $download
    $sums = Join-Path $runtimeRoot 'SHASUMS256.txt'
    Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" -OutFile $sums
    $expected = ((Get-Content $sums | Where-Object { $_ -match " $asset$" }) -split ' ')[0]
    $actual = (Get-FileHash -Algorithm SHA256 $download).Hash.ToLowerInvariant()
    if (-not $expected -or $expected -ne $actual) {
      Remove-Item $download -Force -ErrorAction SilentlyContinue
      throw 'The helper runtime download did not match its checksum. Nothing was started.'
    }
    Expand-Archive -Force $download -DestinationPath $runtimeRoot
    Remove-Item $download, $sums -Force -ErrorAction SilentlyContinue
  }
}
$cli = Join-Path $root 'bridge/src/cli.js'
$received = Join-Path $root 'received'
$arguments = '"' + $cli + '" receive --control --staging-dir "' + $received + '"'
$process = Start-Process -WindowStyle Hidden -FilePath $nodeBin -ArgumentList $arguments -RedirectStandardOutput $outLog -RedirectStandardError $errorLog -PassThru
Set-Content $pidFile $process.Id
Write-Host 'ShareTexts Quick Share Helper is running. Return to ShareTexts in your browser.'
`;

const windowsStopCmd = `@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Stop ShareTexts Quick Share Helper.ps1"
`;

const windowsStopPs1 = `$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $root 'helper.pid'
if (Test-Path $pidFile) {
  $pidValue = [int](Get-Content $pidFile)
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $pidValue" -ErrorAction SilentlyContinue
  if ($null -ne $process -and $process.CommandLine -match 'bridge[/\\]src[/\\]cli\.js') {
    Stop-Process -Id $pidValue -Force -ErrorAction SilentlyContinue
  }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}
Write-Host 'ShareTexts Quick Share Helper is stopped.'
`;

const readme = `ShareTexts Quick Share Helper

What this does
--------------
Quick Share is a native Android/local-network protocol. A browser cannot
advertise a computer there by itself. This tiny helper does that one job on
this computer; ShareTexts in your browser only talks to the helper on this
same device to show consent, progress, and received content.

Start it
--------
1. Open the folder you downloaded.
2. Double-click "Start ShareTexts Quick Share Helper" for your computer:
   - Windows: the .cmd file
   - macOS: the .command file
   - Linux: the .sh file
3. Return to ShareTexts. It connects itself.

No terminal command is needed. If the computer does not already have Node 24
or newer, the starter downloads the official runtime once and checks its
SHA-256 checksum before starting anything.

Stop it
-------
Double-click the matching "Stop ShareTexts Quick Share Helper" file, or turn
off "Visible in Quick Share" inside ShareTexts. Visibility is controlled from
ShareTexts; nothing is auto-accepted.

Privacy and security boundary
-----------------------------
The helper listens on your local network for Quick Share and exposes a small
control API only on loopback (this computer). Every incoming transfer still
shows its sender, PIN, and content in ShareTexts and waits for Accept or
Decline. The helper is not an AirDrop implementation and does not claim
AirDrop protocol compatibility.
`;

async function collectBridgeFiles() {
  const entries = [];
  async function walk(relative) {
    const absolute = path.join(ROOT, 'bridge', relative);
    for (const item of await fs.readdir(absolute, { withFileTypes: true })) {
      const child = path.join(relative, item.name);
      if (item.isDirectory()) await walk(child);
      else if (item.isFile() && item.name.endsWith('.js')) {
        entries.push({
          name: `sharetexts-quickshare-helper/bridge/${child.replaceAll(path.sep, '/')}`,
          body: await fs.readFile(path.join(absolute, item.name)),
        });
      }
    }
  }
  await walk('src');
  entries.push({ name: 'sharetexts-quickshare-helper/bridge/package.json', body: await fs.readFile(path.join(ROOT, 'bridge/package.json')) });
  return entries;
}

export async function buildQuickShareHelper(outDir = path.join(ROOT, 'dist/downloads')) {
  const entries = [
    { name: 'sharetexts-quickshare-helper/README.txt', body: readme },
    { name: 'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.sh', body: unixStart, executable: true },
    { name: 'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.command', body: unixStart, executable: true },
    { name: 'sharetexts-quickshare-helper/Stop ShareTexts Quick Share Helper.sh', body: unixStop, executable: true },
    { name: 'sharetexts-quickshare-helper/Stop ShareTexts Quick Share Helper.command', body: unixStop, executable: true },
    { name: 'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.cmd', body: windowsCmd },
    { name: 'sharetexts-quickshare-helper/Start ShareTexts Quick Share Helper.ps1', body: windowsPs1 },
    { name: 'sharetexts-quickshare-helper/Stop ShareTexts Quick Share Helper.cmd', body: windowsStopCmd },
    { name: 'sharetexts-quickshare-helper/Stop ShareTexts Quick Share Helper.ps1', body: windowsStopPs1 },
    ...await collectBridgeFiles(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const zip = makeZip(entries);
  await fs.mkdir(outDir, { recursive: true });
  const file = path.join(outDir, 'sharetexts-quickshare-helper.zip');
  await fs.writeFile(file, zip);
  return { file, bytes: zip.length, entries: entries.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await buildQuickShareHelper();
  console.log(`quickshare helper bundle: ${result.file} (${result.entries} entries, ${result.bytes} bytes)`);
}
