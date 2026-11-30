/** Original open-box drawing inspired by Pin UI's file-box perspective.
 * Empty dividers, not example files: Saved items has no content yet.
 * Static on purpose, including hover and reduced motion. The sheet is the
 * interaction; lifting folders here would suggest controls that do not exist. */
export function FileBox({ size = 160, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 220 160" width={size} height={size * 160 / 220}
      className={className} style={{ maxWidth: '100%', height: 'auto' }}
      fill="none" stroke="var(--st-art-ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false" data-art="file-box">
      {/* Open back and interior. Faces use the same light in both themes. */}
      <path d="m34 69 68-32 86 25-66 35Z" className="st-art-shade" />
      <path d="M102 37v66l86 26V62Z" className="st-art-shade" />
      {/* Blank dividers: a saved collection, not a fabricated file list. */}
      <path d="M79 41v53l82 24V47l-19-6-9 8-30-9-7-12-17-5Z" className="st-art-body" />
      <path d="m87 53 64 19m-64-8 64 19" opacity=".18" />
      <path d="M61 54v54l83 24V66l-38-11-6-12-20-6-8 8-11-3Z" className="st-art-shade" />
      <path d="m71 67 63 19" opacity=".18" />
      <path d="M44 67v53l82 24V79l-18-5-7-12-22-7-8 8-27-8Z" className="st-art-body" />
      {/* One small orange tab, with no orange wash across the entire box. */}
      <path d="m78 57 20 6 5 9-32-9Z" fill="var(--st-art-accent)" stroke="none" />
      {/* Front lip occludes the lower dividers, so they sit inside the box. */}
      <path d="m34 69 88 27v56l-88-27Z" className="st-art-body" />
      <path d="m122 96 66-34v66l-66 24Z" className="st-art-shade" />
      <path d="m34 69 88 27 66-34m-66 34v56" />
      <path d="m142 104 24-12" strokeWidth="4" />
      <path d="m68 105 20 6v11l-20-6Z" className="st-art-shade" />
      <path d="m74 112 8 2.5" opacity=".3" />
    </svg>
  );
}
