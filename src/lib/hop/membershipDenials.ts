export function membershipDenialTracker(limit = 3) {
  const counts = new Map<string, number>();
  return {
    record(circleId: string, denied: boolean): boolean {
      if (!denied) { counts.delete(circleId); return false; }
      const previous = counts.get(circleId) ?? 0;
      if (previous >= limit) return false;
      counts.set(circleId, previous + 1);
      return previous + 1 === limit;
    },
    clear(circleId: string): void { counts.delete(circleId); },
  };
}
