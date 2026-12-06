import type { MouseEvent } from 'react';
import { Ellipsis, File, FileText, Image, Link, Music2, Video, Check } from 'lucide-react';
import type { ChatMessage } from '../types';
import { useI18n } from '../lib/i18n';
import { fmtTime } from '../lib/format';
import { roomItemDate, roomItemKind } from '../lib/roomSurface';

const icons = { text: FileText, link: Link, image: Image, video: Video, audio: Music2, file: File };

export function RoomItemHeader({ message, sender, selecting, selected, onSelect, onActions }: {
  message: ChatMessage;
  sender: string;
  selecting: boolean;
  selected: boolean;
  onSelect?: () => void;
  onActions: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t, lang } = useI18n();
  const kind = roomItemKind(message);
  const Icon = icons[kind];
  const date = roomItemDate(message.timestamp);
  return <header className="st-room-item-header">
    <span className="st-room-kind"><Icon className="h-4 w-4" aria-hidden />{t(`room.kind.${kind}`)}</span>
    <span className="st-room-item-origin" title={sender}>{sender}</span>
    <time dateTime={date?.toISOString()} data-testid="msg-time">{date ? fmtTime(lang, date) : ''}</time>
    {selecting ? <button type="button" onClick={onSelect} aria-pressed={selected} aria-label={t('select.aria')} className="st-room-item-action" data-testid="message-selection-marker">
      <span className="st-room-check" data-selected={selected}>{selected && <Check className="h-3 w-3" />}</span>
    </button> : <button type="button" onClick={onActions} className="st-room-item-action" aria-label={t('msg.actions')} aria-haspopup="menu" data-testid="item-actions">
      <Ellipsis className="h-5 w-5" />
    </button>}
  </header>;
}
