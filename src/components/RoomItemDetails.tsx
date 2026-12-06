import type { ChatMessage } from '../types';
import { useSession } from '../lib/SessionContext';
import { useI18n } from '../lib/i18n';
import { fmtShortDate, fmtTime } from '../lib/format';
import { formatBytes } from '../lib/utils';
import { messageState, ITEM_STATE_LABEL } from '../lib/itemState';
import { transferStatusText } from './MessageCard';
import { roomItemKind } from '../lib/roomSurface';
import { roomDeviceLabel } from '../lib/roomTabs';
import { OverlaySheet } from './OverlaySheet';

export function RoomItemDetails({ message, onClose }: { message?: ChatMessage; onClose: () => void }) {
  const { t, lang } = useI18n();
  const { session, peers, activeDeviceId } = useSession();
  const sender = message?.sender === 'me' ? roomDeviceLabel(peers, peers.find(peer => peer.isSelf)?.id, session.deviceName)
    : roomDeviceLabel(peers, message?.senderParticipantId, message?.senderDeviceName || (!message?.senderParticipantId ? session.partnerName : null) || t('picker.unknownDevice'));
  const attachment = message?.attachment;
  const status = message && messageState(message, activeDeviceId);
  const received = message?.sender === 'partner' && (!attachment || (attachment.status === 'complete' && !!attachment.url));
  const statusLabel = received ? t('msg.received') : attachment && attachment.status !== 'complete'
    ? transferStatusText(attachment, message?.sender === 'me', t)
    : attachment && message?.sender === 'partner' && !attachment.url ? t('status.restoring', { pct: '' })
    : status ? t(ITEM_STATE_LABEL[status] as Parameters<typeof t>[0]) : '';
  const ids = message?.recipientParticipantIds ?? attachment?.recipients?.map(recipient => recipient.recipientId);
  return <OverlaySheet open={!!message} onClose={onClose} label={t('room.details')} testId="item-details">
    {message && <div className="p-6 text-apple-ink dark:text-white">
      <h2 className="text-[20px] font-medium mb-4 pr-12">{t('room.details')}</h2>
      <p className="text-[16px] break-words [overflow-wrap:anywhere] mb-6 line-clamp-3">{attachment?.name || message.text}</p>
      <dl className="st-room-details">
        <dt>{t('room.from')}</dt><dd>{sender}</dd>
        {message.sender === 'me' && <><dt>{t('room.to')}</dt><dd>{ids?.length ? ids.map(id => roomDeviceLabel(peers, id, t('picker.unknownDevice'))).join(', ') : session.partnerName || t('picker.unknownDevice')}</dd></>}
        <dt>{t('room.kindLabel')}</dt><dd>{t(`room.kind.${roomItemKind(message)}`)}</dd>
        <dt>{t('room.sharedAt')}</dt><dd>{fmtShortDate(lang, message.timestamp)} {fmtTime(lang, message.timestamp)}</dd>
        <dt>{t('room.status')}</dt><dd>{statusLabel}</dd>
        {attachment && <><dt>{t('room.size')}</dt><dd>{formatBytes(attachment.size)}</dd></>}
      </dl>
    </div>}
  </OverlaySheet>;
}
