import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

mkdirSync('audit', { recursive: true });
// Browser gates normally use a private ephemeral port so a developer's (or
// another agent's) long-running wrangler on 8787 cannot turn the layout gate
// into a fight over shared mutable state. 8787 remains the default for direct
// use because the rest of the repository documents that port.
const PORT = String(process.env.CI_WORKER_PORT || '8787');
const pidPath = PORT === '8787' ? 'audit/worker.pid' : `audit/worker-${PORT}.pid`;
const health = async () => {
  // A cold miniflare on a loaded machine answers /health in seconds, not
  // milliseconds — the log shows 2-16 s responses on this very box while the
  // behavioral gates still pass green once it is up. A dead worker never
  // answers at all, so a generous probe costs nothing but patience.
  try { return (await fetch(`http://localhost:${PORT}/health`, { signal: AbortSignal.timeout(10_000) })).ok; }
  catch { return false; }
};
if (process.argv.includes('--restart')) {
  // No pid file means this machine has not started one yet: nothing to stop.
  const pid = existsSync(pidPath) ? Number(readFileSync(pidPath, 'utf8')) : 0;
  if (pid && process.platform === 'win32') {
    // Windows has no process groups to signal; taskkill /T takes the tree.
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else if (pid) {
    try { process.kill(-pid, 'SIGTERM'); }
    catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  for (let i = 0; i < 30 && await health(); i++) await delay(1000);
  if (await health()) throw new Error('Previous CI Worker did not stop');
}
const log = openSync('audit/worker.log', 'a');
const child = spawn(process.execPath, [
  'node_modules/wrangler/bin/wrangler.js', 'dev', '--config', 'worker/wrangler.toml', '--local', '--ip', '127.0.0.1', '--port', PORT,
  '--var', 'ALLOWED_ORIGINS:http://localhost:3311',
  // Browser gates exercise the real grace-expiry eviction path, but a 60s
  // wait per run is not a gate anyone can afford. Production wrangler.toml
  // never defines this var, so the override only exists where a test asks.
  ...(process.env.CI_DISCONNECT_GRACE_MS ? ['--var', `DISCONNECT_GRACE_MS:${process.env.CI_DISCONNECT_GRACE_MS}`] : []),
  ...(process.env.CI_PRESENCE_INVITE_TTL_MS ? ['--var', `PRESENCE_INVITE_TTL_MS:${process.env.CI_PRESENCE_INVITE_TTL_MS}`] : []),
], { detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
writeFileSync(pidPath, String(child.pid));
child.unref();
for (let i = 0; i < 60; i++) {
  if (await health()) {
    console.log(`PASS local signaling Worker ready on http://localhost:${PORT}`);
    process.exit(0);
  }
  await delay(1000);
}
console.error(readFileSync('audit/worker.log', 'utf8'));
throw new Error('Local signaling Worker failed readiness');
