import type { DeviceKind } from '../lib/deviceProfile';

/**
 * DeviceArt — compact icon-sized device tile for strips, recents, and pickers.
 *
 * One system across all six device classes (phone / tablet / laptop / desktop /
 * tv / projector), drawn in the app's stroke language and tinted by the brand
 * hue where the platform genuinely exposes one. Empty always beats fake.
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

function ScreenMark({ x, y, s, tone }: { x: number; y: number; s: number; tone: string }) {
  const u = s;
  return (
    <g stroke={tone} strokeWidth={u * 0.55} strokeLinecap="round" fill="none">
      <rect x={x} y={y} width={u * 2.2} height={u * 2.2} rx={u * 0.6} />
      <rect x={x + u * 2.6} y={y + u * 2.6} width={u * 2.2} height={u * 2.2} rx={u * 0.6} />
      <path d={`M ${x + u * 2.1} ${y + u * 1.35} L ${x + u * 3.4} ${y + u * 2.75}`} />
    </g>
  );
}

export function DeviceArt({ kind, model, gpu, size = 56, mark = true, pulse = false, isPressed = false, hasFocus = false, className }: DeviceArtProps) {
  const accent = (kind === 'desktop' || kind === 'laptop')
    ? (gpu ? ({ NVIDIA: '#76b900', AMD: '#ed1c24', Intel: '#0071c5', Apple: '#8e8e93' } as Record<string, string>)[gpu] ?? '' : '')
    : brandAccentForModel(model ?? '');
  const accentSoft = accent ? `${accent}1f` : '';
  const stroke = 'currentColor';
  const svg = Math.round(size * 0.56);

  const baseScale = isPressed ? 0.96 : 1;
  const focusClass = hasFocus ? ' focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus' : '';

  return (
    <span
      className={`relative shrink-0 inline-flex items-center justify-center rounded-[26%] border ${className ?? ''}${focusClass}`}
      style={{
        width: size,
        height: size,
        background: accentSoft || 'rgba(240,100,19,0.08)',
        borderColor: accent ? `${accent}40` : 'rgba(240,100,19,0.18)',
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
      <svg width={svg} height={svg} viewBox="0 0 48 48" fill="none" className="text-apple-ink/70 dark:text-white/75">
        {kind === 'phone' && (
          <>
            <rect x="15" y="4" width="18" height="40" rx="5" stroke={stroke} strokeWidth="2.4" />
            <rect x="18" y="9" width="12" height="27" rx="1.5" fill={accentSoft || 'rgba(240,100,19,0.10)'} stroke={accent ? `${accent}55` : 'rgba(240,100,19,0.28)'} strokeWidth="1" />
            <path d="M21.5 6.2h5" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
            <path d="M21 40.5h6" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
            {mark && <ScreenMark x={20.5} y={17} s={1.5} tone={accent || '#f06413'} />}
          </>
        )}
        {kind === 'tablet' && (
          <>
            <rect x="8" y="6" width="32" height="36" rx="5" stroke={stroke} strokeWidth="2.4" />
            <rect x="12" y="10" width="24" height="26" rx="1.5" fill={accentSoft || 'rgba(240,100,19,0.10)'} stroke={accent ? `${accent}55` : 'rgba(240,100,19,0.28)'} strokeWidth="1" />
            <path d="M21 39h6" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
            {mark && <ScreenMark x={17.5} y={16.5} s={2.1} tone={accent || '#f06413'} />}
          </>
        )}
        {kind === 'laptop' && (
          <>
            <rect x="8" y="9" width="32" height="23" rx="3.5" stroke={stroke} strokeWidth="2.4" />
            <rect x="11.5" y="12.5" width="25" height="16" rx="1.5" fill={accentSoft || 'rgba(240,100,19,0.10)'} stroke={accent ? `${accent}55` : 'rgba(240,100,19,0.28)'} strokeWidth="1" />
            <path d="M4 36.5h40" stroke={stroke} strokeWidth="2.6" strokeLinecap="round" />
            {mark && <ScreenMark x={18.5} y={15.5} s={2} tone={accent || '#f06413'} />}
          </>
        )}
        {kind === 'desktop' && (
          <>
            <rect x="4" y="7" width="40" height="26" rx="4" stroke={stroke} strokeWidth="2.4" />
            <rect x="7.5" y="10.5" width="33" height="19" rx="1.8" fill={accentSoft || 'rgba(240,100,19,0.10)'} stroke={accent ? `${accent}55` : 'rgba(240,100,19,0.28)'} strokeWidth="1" />
            <path d="M24 33v5" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
            <path d="M15.5 41h17" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
            {mark && <ScreenMark x={17.5} y={15} s={2.3} tone={accent || '#f06413'} />}
          </>
        )}
        {kind === 'tv' && (
          <>
            <rect x="4" y="9" width="40" height="25" rx="3" stroke={stroke} strokeWidth="2.4" />
            <rect x="7" y="12" width="34" height="19" rx="1.4" fill={accentSoft || 'rgba(240,100,19,0.10)'} stroke={accent ? `${accent}55` : 'rgba(240,100,19,0.28)'} strokeWidth="1" />
            <path d="M14 34l-3 5M34 34l3 5" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" />
            {mark && <ScreenMark x={17.5} y={16} s={2.2} tone={accent || '#f06413'} />}
          </>
        )}
        {kind === 'projector' && (
          <>
            <rect x="6" y="15" width="30" height="18" rx="4.5" stroke={stroke} strokeWidth="2.4" />
            <circle cx="27" cy="24" r="5" fill={accentSoft || 'rgba(240,100,19,0.14)'} stroke={accent || '#f06413'} strokeWidth="1.8" />
            <path d="M11 21h6M11 27h6" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
            <path d="M36 21l7-4v14l-7-4" stroke={accent || '#f06413'} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
      </svg>
      {(kind === 'desktop' || kind === 'laptop') && gpu && size >= 48 && (
        <span
          className={`absolute -bottom-1.5 -right-1.5 px-1.5 h-[15px] min-w-[15px] rounded-[8px] flex items-center justify-center text-[8.5px] font-medium tracking-wide ${VENDOR_STYLE[gpu] ?? VENDOR_STYLE.Apple}`}
        >
          {gpu === 'Intel' ? 'i' : gpu.charAt(0)}
        </span>
      )}
      {kind !== 'desktop' && kind !== 'laptop' && accent && size >= 48 && (
        <span
          className="absolute -bottom-1 -right-1 w-3 h-3 rounded-full border-2 border-white dark:border-surface-dark"
          style={{ background: accent }}
        />
      )}
      {pulse && (
        <span className="absolute bottom-0.5 left-0.5 w-2 h-2 rounded-full bg-[#f06413] dark:bg-azure-400 st-status-dot" />
      )}
    </span>
  );
}
