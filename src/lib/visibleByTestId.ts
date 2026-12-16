export function visibleByTestId(testId: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  return el?.isConnected && el.getClientRects().length > 0 ? el : null;
}

export function visibleActiveElement(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body && active.isConnected && active.getClientRects().length > 0
    ? active
    : null;
}

export type TaskOpener = {
  element: HTMLElement | null;
  testId: string | null;
  fallbackTestId: 'home-send' | 'home-receive';
};

export function captureTaskOpener(fallbackTestId: TaskOpener['fallbackTestId']): TaskOpener {
  const active = visibleActiveElement();
  const labelled = active?.closest('[data-testid]') as HTMLElement | null;
  return { element: active, testId: labelled?.dataset.testid ?? null, fallbackTestId };
}

