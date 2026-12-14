// Test-only esbuild entry: one bundle containing the presence transport and
// the lightweight visibility policy it coordinates. Keeping this as a real
// file lets the dead-code gate see exactly which production exports the
// behavior harness exercises.
export * from '../src/lib/nearby';
export * from '../src/lib/nearbyVisibility';
export * from '../src/lib/nearbyTrust';
