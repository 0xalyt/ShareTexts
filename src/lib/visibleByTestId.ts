export function visibleByTestId(testId: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  return el?.isConnected && el.getClientRects().length > 0 ? el : null;
}
