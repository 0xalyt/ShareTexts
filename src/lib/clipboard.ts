/**
 * Copy text with an honest answer. The async clipboard API is the modern
 * path; the textarea + execCommand fallback covers denied permission and
 * older engines. Returns whether the text actually reached the clipboard —
 * callers must never show "copied" on false.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // fall through to the legacy path
  }
  const previous = document.activeElement;
  const host = previous?.closest('[role="dialog"]') ?? document.body;
  const area = document.createElement('textarea');
  try {
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    host.appendChild(area);
    area.focus({ preventScroll: true });
    area.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    if (previous instanceof HTMLElement && previous.isConnected) {
      previous.focus({ preventScroll: true });
    }
  }
}
