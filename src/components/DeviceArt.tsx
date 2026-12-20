import { DevicePortrait } from './DevicePortrait';
import type { DeviceKind } from '../lib/deviceProfile';

/**
 * DeviceArt — compact icon-sized hardware tile for strips, recents, and pickers.
 * Delegates hardware rendering to DevicePortrait so every surface shares one
 * studio-crafted visual language instead of flat stroke wireframes.
 */

const VENDOR_STYLE: Record<string, string> = {
  NVIDIA: 'bg-[#76b900]/15 text-[#5a8f00] dark:text-[#a3e635]',
  AMD: 'bg-[#ed1c24]/12 text-[#c81e24] dark:text-[#f87171]',
  Intel: 'bg-[#0071c5]/12 text-[#0068b5] dark:text-[#7cc4ff]',
  Apple: 'bg-apple-ink/[0.07] dark:bg-white/[0.12] text-apple-ink/70 dark:text-white/70',
};

function brandAccentForModel(model: string): string {
  if (/^SM-|SAMSUNG|Galaxy/i.test(model)) return '#1428a0';
  if (/Pixel/i.test(model)) return '#0f9d76';
  if (/^(CPH|RMX|OPPO|OnePlus|KB2|LE2)/i.test(model)) return '#f46800';
  if (/(Redmi|Xiaomi|POCO)/i.test(model)) return '#ff6900';
  if (/^(M210|V23|vivo|I2)/i.test(model)) return '#415fff';
  return '';
}

interface DeviceArtProps {
  kind: DeviceKind;
  model?: string;
  gpu?: string;
  size?: number;
  mark?: boolean;
  pulse?: boolean;
  isPressed?: boolean;
  hasFocus?: boolean;
  className?: string;
}

export function DeviceArt({
  kind,
  model,
  gpu,
  size = 56,
  pulse = false,
  isPressed = false,
  hasFocus = false,
  className,
}: DeviceArtProps) {
  const accent = (kind === 'desktop' || kind === 'laptop')
    ? (gpu ? ({ NVIDIA: '#76b900', AMD: '#ed1c24', Intel: '#0071c5', Apple: '#8e8e93' } as Record<string, string>)[gpu] ?? '' : '')
    : brandAccentForModel(model ?? '');

  const baseScale = isPressed ? 0.96 : 1;
  const focusClass = hasFocus ? ' focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus' : '';

  return (
    <span
      className={`relative shrink-0 inline-flex items-center justify-center rounded-[26%] border border-black/[0.06] bg-gradient-to-b from-[#fafafb] to-[#eff0f3] p-1 dark:border-white/[0.09] dark:from-[#2c2e34] dark:to-[#222429] ${className ?? ''}${focusClass}`}
      style={{
        width: size,
        height: size,
        transform: `scale(${baseScale})`,
      }}
      aria-hidden
    >
      {pulse && (
        <span
          className="absolute -inset-1.5 rounded-[30%] st-halo-ring"
          style={{ borderColor: accent ? `${accent}66` : undefined }}
        />
      )}
      <DevicePortrait kind={kind} model={model} className="h-full w-full" />
      {(kind === 'desktop' || kind === 'laptop') && gpu && size >= 48 && (
        <span
          className={`absolute -bottom-1.5 -right-1.5 px-1.5 h-[15px] min-w-[15px] rounded-[8px] flex items-center justify-center text-[8.5px] font-medium tracking-wide ${VENDOR_STYLE[gpu] ?? VENDOR_STYLE.Apple}`}
        >
          {gpu === 'Intel' ? 'i' : gpu.charAt(0)}
        </span>
      )}
      {pulse && (
        <span className="absolute bottom-0.5 left-0.5 w-2 h-2 rounded-full bg-[#f06413] dark:bg-azure-400 st-status-dot" />
      )}
    </span>
  );
}
