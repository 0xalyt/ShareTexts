import { useState } from 'react';
import { motion } from 'motion/react';
import type { ChatMessage } from '../types';
import { messageState } from '../lib/itemState';
import { useMotionPreference } from '../lib/useMotionPreference';
import { DUR, EASE } from '../lib/motion/tokens';

/** Bleap's warm-to-cool arrival wash, confined to the item it describes.
 * Content is already usable underneath it. It never gates delivery or replays
 * for restored history; a real completion may interrupt the in-flight sweep. */
export function RoomHandoff({ message }: { message: ChatMessage }) {
  const reduced = useMotionPreference();
  const state = messageState(message);
  const complete = message.attachment
    ? message.attachment.status === 'complete' && !!message.attachment.url
    : message.sender === 'partner' || ['sent', 'delivered', 'seen'].includes(state);
  const [fresh] = useState(() => Math.abs(Date.now() - message.timestamp) < 1500);
  const failed = message.delivery === 'failed' || ['failed', 'cancelled', 'paused'].includes(message.attachment?.status ?? '');
  // Freshness is captured once. Rehydrating an older file's URL must not turn
  // restoration into a new arrival; fresh transfers still react to completion.
  const animate = !reduced && !failed && fresh;
  const direction = message.sender === 'me' ? -1 : 1;
  return <span className="st-room-handoff" aria-hidden="true" data-testid="room-handoff" data-complete={complete}>
    <motion.span
      key={complete ? 'complete' : 'moving'}
      className="st-room-handoff-wash"
      initial={animate ? { y: `${-110 * direction}%`, opacity: .14 } : false}
      animate={{ y: `${110 * direction}%`, opacity: 0 }}
      transition={{ duration: animate ? DUR.short / 1000 : 0, ease: EASE.out }}
    />
  </span>;
}
