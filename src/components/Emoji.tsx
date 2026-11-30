"use client";

// ---------------------------------------------------------------------------
// Emoji — renders one reaction with the device's Unicode emoji font. One component, so the
// picker, the burst particles and the message chips can never disagree.
//
// Fixed dimensions preserve layout across device fonts, with no image requests.
// ---------------------------------------------------------------------------

import { memo } from 'react';
import { emojiChar, reactionById, reactionByChar } from '../lib/emoji';

export interface EmojiProps {
  /** Reaction id (preferred) or native character key. */
  id?: string;
  char?: string;
  /** Rendered box in px. Always applied to width AND height (no layout shift).
   *  Standard sizes in chrome are 20 | 24 | 32; the reaction picker and its
   *  burst particles keep their own 26/30/42 metrics. */
  size?: number;
  className?: string;
}

export const Emoji = memo(function Emoji({ id, char, size = 20, className }: EmojiProps) {
  const key = id ?? char ?? '';
  const entry = id ? reactionById(id) : reactionByChar(char ?? '');
  const native = emojiChar(key);

  return (
    <span
      role="img"
      aria-label={entry?.label ?? native}
      className={className}
      style={{
        fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", emoji, sans-serif',
        fontSize: Math.round(size * 0.86),
        lineHeight: 1,
        width: size,
        height: size,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {native}
    </span>
  );
});
