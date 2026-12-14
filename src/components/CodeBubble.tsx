/**
 * CodeBubble — shared code rendered the way code deserves: a dark surface
 * inspired by VS Code's Dark+ palette, honest syntax coloring, and a small
 * badge up top carrying the language's real logo and name when detection is
 * sure enough to claim one (unclaimed code gets the surface, never a guess).
 *
 * Everything here is paint over the exact original string — the tokenizer's
 * spans tile it byte-for-byte, so copy always yields what was sent.
 */
import React, { useMemo } from 'react';
import { detectCode, tokenizeCode, type TokenType } from '../lib/codeDetect';

/** VS Code Dark+ token colors. */
const TOKEN_COLORS: Record<TokenType, string> = {
  plain: '#d4d4d4',
  keyword: '#569cd6',
  string: '#ce9178',
  comment: '#6a9955',
  number: '#b5cea8',
  type: '#4ec9b0',
  func: '#dcdcaa',
};

export const CodeBubble: React.FC<{ text: string }> = React.memo(({ text }) => {
  const detection = useMemo(() => detectCode(text), [text]);
  const tokens = useMemo(() => tokenizeCode(text, detection.lang), [text, detection.lang]);
  const lang = detection.lang;

  return (
    <div
      data-testid="code-surface"
      className="overflow-hidden rounded-[10px] border border-black/[0.35] dark:border-white/[0.14]"
      style={{ backgroundColor: '#1e1e1e' }}
    >
      {/* Badge strip: the language's real logo first, then its name — small,
          quiet, honest. No language claim means the generic glyph only. */}
      <div className="flex items-center gap-1.5 border-b border-white/[0.07] px-2.5 py-[5px]" style={{ backgroundColor: '#252526' }}>
        {lang?.logoPath ? (
          <svg
            data-testid="code-lang-logo"
            viewBox="0 0 24 24"
            className="h-[13px] w-[13px] shrink-0"
            role="img"
            aria-hidden="true"
          >
            <path fill={lang.logoColor ?? '#d4d4d4'} d={lang.logoPath} />
          </svg>
        ) : (
          <span data-testid="code-lang-logo" className="font-sans text-[10px] leading-none text-[#858585]" aria-hidden="true">{'</>'}</span>
        )}
        <span data-testid="code-lang-badge" className="text-[11px] font-medium tracking-wide text-[#999999]">
          {lang ? lang.name : 'Code'}
        </span>
      </div>
      <pre
        className="overflow-x-auto overscroll-x-contain px-3 py-2.5 font-mono text-[12.5px] leading-[1.55] whitespace-pre"
        style={{ color: TOKEN_COLORS.plain, tabSize: 4 }}
      >
        {tokens.map((tok, i) => (
          <span key={i} data-token={tok.type} style={{ color: TOKEN_COLORS[tok.type] }}>{tok.text}</span>
        ))}
      </pre>
    </div>
  );
});
