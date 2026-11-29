#!/usr/bin/env node
/** Feedback contracts without a physical motor or production services. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { transform } from 'esbuild';

const { code } = await transform(await readFile(new URL('../src/lib/haptics.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs' });
function fixture() {
  const calls = [];
  const prefs = new Map();
  const state = { now: 0, reduced: false, active: true, visible: true };
  const context = {
    exports: {}, module: { exports: {} },
    window: { matchMedia: () => ({ matches: state.reduced }) },
    document: { get visibilityState() { return state.visible ? 'visible' : 'hidden'; } },
    navigator: { userAgent: 'Android', userActivation: { get hasBeenActive() { return state.active; } }, vibrate: pattern => { calls.push(pattern); return true; } },
    localStorage: { getItem: key => prefs.get(key) ?? null },
    performance: { now: () => state.now },
  };
  vm.runInNewContext(code, context);
  return { api: context.module.exports, calls, prefs, state, context };
}

for (const gate of ['reduced', 'activation', 'visibility', 'master', 'event', 'ios', 'unsupported']) {
  const { api, calls, prefs, state, context } = fixture();
  if (gate === 'reduced') state.reduced = true;
  if (gate === 'activation') state.active = false;
  if (gate === 'visibility') state.visible = false;
  if (gate === 'master') prefs.set(api.HAPTICS_STORE, '0');
  if (gate === 'event') prefs.set(`${api.HAPTICS_STORE}.success`, '0');
  if (gate === 'ios') context.navigator.userAgent = 'iPhone';
  if (gate === 'unsupported') delete context.navigator.vibrate;
  api.hapticArrive();
  assert.equal(calls.length, 0, `${gate} must silence feedback`);
}
{
  const { api, calls, state, prefs } = fixture();
  api.hapticTap();
  assert.equal(calls.length, 0, 'Everyday tap texture stays opt-in');
  api.hapticTick();
  api.hapticSuccess();
  api.hapticArrive();
  api.hapticTick();
  assert.equal(calls.length, 2, 'Success may replace selection; duplicates and quieter cues cannot restart it');
  api.haptic('error');
  assert.equal(calls.length, 3, 'Errors remain immediate');
  state.now = 160;
  api.hapticArrive();
  assert.equal(calls.length, 4, 'A later real arrival still gets feedback');
  assert.equal(calls[3], 10, 'Arrivals retain the room pass single quiet tick');
  prefs.set(api.HAPTICS_STORE, '0');
  state.now += 200;
  api.hapticArrive();
  assert.equal(calls.length, 4, 'Live opt-out takes effect on the next event');
}
{
  const { api, context } = fixture();
  context.navigator.vibrate = () => { throw new Error('unsupported'); };
  assert.doesNotThrow(() => api.hapticSuccess());
  context.localStorage.getItem = () => { throw new Error('private storage'); };
  assert.doesNotThrow(() => api.hapticSuccess());
}
console.log('PASS haptics: preferences, visibility, activation, reduced motion, priority, burst coalescing and unsupported APIs');
