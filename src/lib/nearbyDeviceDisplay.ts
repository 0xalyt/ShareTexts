/** Shared Nearby device naming — cards, overlays, and suggestion strips
 *  must read the same way: exact model first, deliberate owner name second. */

const GENERIC_DEVICE_LABELS = new Set([
  'phone', 'tablet', 'laptop', 'desktop', 'tv', 'projector', 'computer', 'pc', 'linux pc',
  'windows pc', 'mac', 'android', 'android phone', 'android tablet', 'device', 'smart tv',
  'linux workstation', 'windows', 'linux', 'chromebook', 'desktop pc', 'unknown',
]);

const GENERIC_NAME_RE =
  /^(linux|windows|mac|android|chrome ?os|iphone|ipad)?\s*(pc|phone|tablet|desktop|laptop|device)?$/i;

export function isGenericDeviceName(name: string): boolean {
  const announced = name.trim();
  if (!announced) return true;
  if (GENERIC_NAME_RE.test(announced)) return true;
  if (/^macbook$/i.test(announced)) return true;
  return (
    /^(android|iphone|ipad|mac|windows|linux|desktop|laptop|phone|tablet)\b/i.test(announced)
    && announced.split(/\s+/).length <= 2
  );
}

export function isGenericModelLabel(model: string): boolean {
  return GENERIC_DEVICE_LABELS.has(model.trim().toLowerCase());
}

export function nearbyDeviceTitle(device: { name: string; model?: string }): {
  title: string;
  subtitle: string;
  modelLeads: boolean;
} {
  const model = device.model?.trim() ?? '';
  const name = device.name.trim();
  const modelLeads = Boolean(model) && !isGenericModelLabel(model);
  const title = modelLeads ? model : (name || model);
  const subtitle =
    modelLeads && name && name.toLowerCase() !== model.toLowerCase() && !isGenericDeviceName(name)
      ? name
      : '';
  return { title, subtitle, modelLeads };
}