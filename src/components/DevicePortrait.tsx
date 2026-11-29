import React, { useId } from 'react';

/** Original, unbranded category illustrations, not claimed hardware photos.
 * Browsers cannot identify a desktop chassis or an iPhone generation. Keep
 * the silhouette tied to the announced kind; never infer a model from a name.
 * The SVG is local, resolution-independent and makes no image-service calls. */
export function DevicePortrait({ kind, className = '' }: {
  kind: 'phone' | 'tablet' | 'desktop';
  className?: string;
}) {
  const id = useId().replace(/:/g, '');
  const paint = (name: string) => `url(#${id}-${name})`;
  const mobile = kind !== 'desktop';
  const x = kind === 'phone' ? 87 : 58;
  const width = kind === 'phone' ? 66 : 124;
  return (
    <svg viewBox="0 0 240 176" fill="none" aria-hidden="true" focusable="false" className={className}>
      <defs>
        <linearGradient id={`${id}-metal`} x1="60" y1="16" x2="177" y2="160" gradientUnits="userSpaceOnUse">
          <stop stopColor="#e4e5e7" /><stop offset=".24" stopColor="#8d9298" />
          <stop offset=".5" stopColor="#f1f2f3" /><stop offset=".77" stopColor="#72777f" /><stop offset="1" stopColor="#c7cace" />
        </linearGradient>
        <linearGradient id={`${id}-screen`} x1="80" y1="30" x2="155" y2="142" gradientUnits="userSpaceOnUse">
          <stop stopColor="#27353c" /><stop offset=".56" stopColor="#536a73" /><stop offset="1" stopColor="#a1b6bd" />
        </linearGradient>
        <linearGradient id={`${id}-light`} x1="74" y1="30" x2="158" y2="146" gradientUnits="userSpaceOnUse">
          <stop stopColor="white" stopOpacity=".25" /><stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`${id}-shadow`}>
          <stop stopColor="black" stopOpacity=".22" /><stop offset="1" stopColor="black" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="120" cy="157" rx={mobile ? 69 : 99} ry="10" fill={paint('shadow')} />
      {mobile ? (
        <g transform={kind === 'phone' ? 'rotate(9 120 88)' : 'rotate(-7 120 88)'}>
          <rect x={x} y="13" width={width} height="144" rx={kind === 'phone' ? 15 : 12} fill={paint('metal')} stroke="#747b82" strokeWidth=".6" />
          <rect x={x + 2.5} y="15.5" width={width - 5} height="139" rx={kind === 'phone' ? 13 : 10} fill="#14171a" />
          <rect x={x + 6} y="21" width={width - 12} height="128" rx={kind === 'phone' ? 10 : 6} fill={paint('screen')} />
          <path d={`M${x + 6} 102 Q120 46 ${x + width - 6} 69 V${kind === 'phone' ? 139 : 143} Q120 103 ${x + 6} 126Z`} fill="#c2d2d5" fillOpacity=".2" />
          <rect x={x + 6} y="21" width={width - 12} height="128" rx={kind === 'phone' ? 10 : 6} fill={paint('light')} />
          <circle cx="120" cy="18.5" r="1.2" fill="#4b545d" />
          {kind === 'phone' && <path d="M110 144h20" stroke="white" strokeOpacity=".55" strokeWidth="2" strokeLinecap="round" />}
          <rect x="104" y="66" width="22" height="22" rx="6" fill="white" fillOpacity=".9" />
          <rect x="115" y="78" width="22" height="22" rx="6" fill="white" fillOpacity=".2" stroke="white" strokeOpacity=".8" />
          <path d="m115 82 11 0" stroke="#445c66" strokeWidth="2" strokeLinecap="round" />
        </g>
      ) : (
        <>
          <path d="m108 123-4 24h32l-4-24" fill={paint('metal')} stroke="#8c939a" strokeWidth=".6" />
          <rect x="25" y="24" width="190" height="108" rx="8" fill={paint('metal')} stroke="#8c939a" strokeWidth=".7" />
          <rect x="28" y="27" width="184" height="99" rx="6" fill="#14171a" />
          <rect x="33" y="32" width="174" height="89" rx="3" fill={paint('screen')} />
          <path d="M33 99Q105 28 207 65v56H33Z" fill="#c2d2d5" fillOpacity=".2" />
          <rect x="33" y="32" width="174" height="89" rx="3" fill={paint('light')} />
          <circle cx="120" cy="29" r=".8" fill="#6c747b" />
          <rect x="103" y="57" width="24" height="24" rx="6" fill="white" fillOpacity=".9" />
          <rect x="115" y="70" width="24" height="24" rx="6" fill="white" fillOpacity=".2" stroke="white" strokeOpacity=".8" />
          <path d="M115 75h12" stroke="#445c66" strokeWidth="2" strokeLinecap="round" />
          <path d="M97 147h46l6 4H91l6-4Z" fill={paint('metal')} stroke="#8c939a" strokeWidth=".6" />
        </>
      )}
    </svg>
  );
}
