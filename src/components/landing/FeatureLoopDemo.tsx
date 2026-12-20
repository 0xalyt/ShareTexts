/**
 * Looping animated micro-demos for the four core ShareTexts features:
 * Live Rooms, Nearby Devices, Temporary Spaces, and Linked Devices (Hop).
 *
 * Pure vector + composite-only CSS animations (transform & opacity only).
 * Under prefers-reduced-motion: reduce, each scene rests on its complete
 * settled frame so every visual cue stays readable without motion.
 */
export type FeatureDemoKind = 'room' | 'nearby' | 'spaces' | 'hop';

export function FeatureLoopDemo({ feature }: { feature: FeatureDemoKind }) {
  if (feature === 'room') {
    return (
      <div className="how-demo-stage" aria-hidden="true">
        <svg className="how-demo-svg" data-illustration="room" viewBox="0 0 360 220" aria-hidden="true" focusable="false">
          {/* Phone on the left */}
          <g className="how-device">
            <rect x="36" y="42" width="76" height="136" rx="16" className="how-shell" />
            <rect x="42" y="52" width="64" height="116" rx="10" className="how-screen" />
            <rect x="64" y="46" width="20" height="3" rx="1.5" className="how-edge" />
            {/* Code pill inside phone */}
            <rect x="50" y="64" width="48" height="18" rx="6" className="how-chip" />
            <text x="74" y="76" textAnchor="middle" className="how-code-text">482 716</text>
            {/* Content lines */}
            <rect x="50" y="92" width="48" height="34" rx="6" className="how-card-fill" />
            <circle cx="62" cy="105" r="5" className="how-accent" />
            <path d="M52 121 L64 111 L74 119 L84 112 L96 121 Z" className="how-ink-soft" />
            <rect x="50" y="134" width="36" height="6" rx="3" className="how-edge" />
            <rect x="50" y="146" width="24" height="6" rx="3" className="how-edge" />
          </g>

          {/* Laptop on the right */}
          <g className="how-device">
            <rect x="196" y="52" width="128" height="92" rx="12" className="how-shell" />
            <rect x="203" y="59" width="114" height="78" rx="7" className="how-screen" />
            <path d="M184 146 H336 C336 153 331 157 324 157 H196 C189 157 184 153 184 146 Z" className="how-edge" />
            {/* Receiving card inside laptop */}
            <g className="how-room-arrive">
              <rect x="215" y="72" width="90" height="52" rx="8" className="how-card-fill" />
              <circle cx="233" cy="91" r="7" className="how-accent" />
              <rect x="247" y="85" width="44" height="6" rx="3" className="how-ink-soft" />
              <rect x="247" y="96" width="30" height="5" rx="2.5" className="how-edge" />
              <circle cx="293" cy="111" r="9" className="how-ok-fill" />
              <path d="M289 111 L292 114 L297.5 108" fill="none" className="how-ok-check" />
            </g>
          </g>

          {/* Dashed bridge */}
          <line x1="122" y1="106" x2="186" y2="106" className="how-bridge" />

          {/* Gliding parcel */}
          <g className="how-room-parcel">
            <rect x="114" y="90" width="34" height="32" rx="8" className="how-parcel" />
            <circle cx="126" cy="102" r="4" className="how-accent" />
            <rect x="120" y="111" width="22" height="4" rx="2" className="how-edge" />
          </g>
        </svg>
      </div>
    );
  }

  if (feature === 'nearby') {
    return (
      <div className="how-demo-stage" aria-hidden="true">
        <svg className="how-demo-svg" data-illustration="nearby" viewBox="0 0 360 220" aria-hidden="true" focusable="false">
          {/* Concentric Wi-Fi discovery rings */}
          <circle cx="180" cy="110" r="34" className="how-radar-ring how-radar-1" />
          <circle cx="180" cy="110" r="34" className="how-radar-ring how-radar-2" />
          <circle cx="180" cy="110" r="78" className="how-radar-guide" />

          {/* Center hub (this device) */}
          <circle cx="180" cy="110" r="22" className="how-hub" />
          <rect x="172" y="99" width="16" height="22" rx="3.5" className="how-screen" />
          <circle cx="180" cy="117" r="1.5" className="how-edge" />

          {/* Nearby device chip surfacing on upper-right */}
          <g className="how-nearby-card">
            <rect x="218" y="42" width="108" height="48" rx="12" className="how-card-fill how-card-stroke" />
            <rect x="229" y="55" width="26" height="19" rx="4" className="how-shell" />
            <rect x="232" y="58" width="20" height="13" rx="2" className="how-screen" />
            <rect x="263" y="57" width="46" height="6" rx="3" className="how-ink-soft" />
            <rect x="263" y="68" width="32" height="5" rx="2.5" className="how-edge" />
            <circle cx="315" cy="52" r="8" className="how-ok-fill how-nearby-check" />
            <path d="M311.5 52 L314 54.5 L318.5 49.5" fill="none" className="how-ok-check how-nearby-check" />
          </g>

          {/* Second nearby device on lower-left */}
          <g className="how-nearby-peer">
            <rect x="36" y="132" width="100" height="44" rx="12" className="how-card-fill how-card-stroke" />
            <rect x="48" y="143" width="14" height="22" rx="3" className="how-shell" />
            <rect x="70" y="146" width="48" height="6" rx="3" className="how-ink-soft" />
            <rect x="70" y="157" width="30" height="5" rx="2.5" className="how-edge" />
          </g>
        </svg>
      </div>
    );
  }

  if (feature === 'spaces') {
    return (
      <div className="how-demo-stage" aria-hidden="true">
        <svg className="how-demo-svg" data-illustration="spaces" viewBox="0 0 360 220" aria-hidden="true" focusable="false">
          {/* Shared Space shelf card */}
          <rect x="48" y="34" width="264" height="152" rx="18" className="how-card-fill how-card-stroke" />
          {/* Header bar: code + lifetime pill */}
          <rect x="64" y="48" width="96" height="24" rx="8" className="how-chip" />
          <text x="112" y="64" textAnchor="middle" className="how-code-text">K7M4 P9Q2</text>
          <rect x="248" y="48" width="48" height="24" rx="12" className="how-accent-soft" />
          <text x="272" y="64" textAnchor="middle" className="how-accent-text">24h</text>

          {/* Three items sliding onto the shelf */}
          <g className="how-space-item how-space-1">
            <rect x="64" y="84" width="232" height="26" rx="8" className="how-screen" />
            <rect x="74" y="91" width="12" height="12" rx="3" className="how-accent" />
            <rect x="94" y="94" width="122" height="6" rx="3" className="how-ink-soft" />
            <rect x="258" y="94" width="28" height="6" rx="3" className="how-edge" />
          </g>

          <g className="how-space-item how-space-2">
            <rect x="64" y="116" width="232" height="26" rx="8" className="how-screen" />
            <circle cx="80" cy="129" r="6" className="how-ok-fill" />
            <rect x="94" y="126" width="96" height="6" rx="3" className="how-ink-soft" />
            <rect x="246" y="126" width="40" height="6" rx="3" className="how-edge" />
          </g>

          <g className="how-space-item how-space-3">
            <rect x="64" y="148" width="232" height="26" rx="8" className="how-screen" />
            <rect x="74" y="155" width="12" height="12" rx="3" className="how-shell" />
            <rect x="94" y="158" width="140" height="6" rx="3" className="how-ink-soft" />
            <rect x="254" y="158" width="32" height="6" rx="3" className="how-edge" />
          </g>
        </svg>
      </div>
    );
  }

  // feature === 'hop' (Linked Devices)
  return (
    <div className="how-demo-stage" aria-hidden="true">
      <svg className="how-demo-svg" data-illustration="hop" viewBox="0 0 360 220" aria-hidden="true" focusable="false">
        {/* Left device */}
        <rect x="40" y="64" width="76" height="114" rx="14" className="how-shell" />
        <rect x="46" y="74" width="64" height="94" rx="9" className="how-screen" />
        <rect x="54" y="92" width="48" height="10" rx="5" className="how-accent-soft" />
        <rect x="54" y="110" width="40" height="6" rx="3" className="how-edge" />
        <rect x="54" y="122" width="32" height="6" rx="3" className="how-edge" />

        {/* Right device (wakes to receive queued parcel) */}
        <rect x="244" y="64" width="76" height="114" rx="14" className="how-shell" />
        <rect x="250" y="74" width="64" height="94" rx="9" className="how-screen" />
        <g className="how-hop-inbox">
          <rect x="258" y="88" width="48" height="40" rx="8" className="how-card-fill" />
          <rect x="266" y="98" width="32" height="5" rx="2.5" className="how-ink-soft" />
          <rect x="266" y="108" width="22" height="5" rx="2.5" className="how-edge" />
          <circle cx="298" cy="120" r="7" className="how-ok-fill" />
          <path d="M295 120 L297.2 122.2 L301.2 117.8" fill="none" className="how-ok-check" />
        </g>

        {/* 4-symbol match verification pill at top */}
        <g className="how-hop-match">
          <rect x="116" y="34" width="128" height="28" rx="14" className="how-card-fill how-card-stroke" />
          <circle cx="142" cy="48" r="5" className="how-accent" />
          <polygon points="168,43 173,53 163,53" className="how-ink-soft" />
          <rect x="187" y="43" width="10" height="10" rx="2" transform="rotate(45 192 48)" className="how-ok-fill" />
          <circle cx="218" cy="48" r="5" className="how-shell" />
        </g>

        {/* Hop arc guide */}
        <path d="M126 116 Q180 72 234 116" fill="none" className="how-bridge" />

        {/* Encrypted parcel hopping across */}
        <g className="how-hop-parcel">
          <rect x="163" y="86" width="34" height="30" rx="9" className="how-parcel" />
          {/* Crisp lock glyph */}
          <path d="M175 99 V96 C175 93.2 177.2 91 180 91 C182.8 91 185 93.2 185 96 V99" fill="none" className="how-lock-shackle" />
          <rect x="173" y="99" width="14" height="10" rx="2.5" className="how-accent" />
        </g>
      </svg>
    </div>
  );
}
