import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { m } from 'motion/react';
import { SPRING } from '../lib/motion/tokens';
import type { ChatMessage } from '../types';
import { useI18n } from '../lib/i18n';
import { sanitizeFilename } from '../lib/utils';
import { cn } from '../lib/utils';
import { createArchive, supportsArchive } from '../lib/fileArchive';
import './room-files.css';

function download(url: string, name: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export const RoomFileGroup: React.FC<{ messages: ChatMessage[]; children: React.ReactNode; animateDisclosure?: boolean }> = ({ messages, children, animateDisclosure = false }) => {
  const { t } = useI18n();
  const [downloadStarted, setDownloadStarted] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const grouped = messages.length > 1;
  // Plain messages keep their original flex/overlay geometry; only an actual
  // file run needs another layout box around its cards.
  if (!grouped) return <>{children}</>;
  const photos = messages.every(m => m.attachment?.type === 'image');
  const media = messages.every(m => m.attachment?.type === 'image' || m.attachment?.type === 'video');
  const ready = messages.every(m => m.attachment?.status === 'complete' && m.attachment.url);
  const canArchive = supportsArchive();
  const saveAll = async () => {
    const files = messages.map(message => message.attachment!);
    if (canArchive) {
      setArchiving(true);
      try {
        const archive = await createArchive(files.map(file => ({
          path: sanitizeFilename(file.name), size: file.size,
          read: async () => {
            if (!file.url?.startsWith('blob:')) throw new Error('Not a local file');
            const response = await fetch(file.url);
            if (!response.ok || !response.body) throw new Error('File unavailable');
            return response.body;
          },
        })), Number.MAX_SAFE_INTEGER);
        const url = URL.createObjectURL(archive.blob);
        download(url, 'ShareTexts.zip');
        setTimeout(() => { URL.revokeObjectURL(url); void archive.discard(); }, 5 * 60_000);
        setDownloadStarted(true);
        return;
      } catch {
        // Keep individual downloads available if the ZIP cannot be made.
      } finally {
        setArchiving(false);
      }
    }
    for (const file of files) download(file.url!, sanitizeFilename(file.name));
    setDownloadStarted(true);
  };
  return (
    <m.div data-room-disclosure-motion initial={false} layout="position" layoutDependency={animateDisclosure} transition={{ layout: animateDisclosure ? SPRING.disclosure : { duration: 0 } }} data-testid={grouped ? 'room-file-group' : undefined} role={grouped ? 'group' : undefined} className={grouped ? 'st-file-group mt-4 min-w-0 rounded-[24px] border border-black/[0.08] dark:border-white/10 p-3' : undefined}>
      {grouped && <div className="flex min-h-11 items-center justify-between gap-3 px-1">
        <h3 className="text-[14px] font-medium text-apple-ink dark:text-white">{t(photos ? 'batch.photos' : 'batch.files', { count: messages.length })}</h3>
        <button type="button" disabled={!ready || archiving} data-testid="save-all-files" className="press flex min-h-11 items-center gap-2 px-2 text-[13px] font-medium text-ember-ink dark:text-ember disabled:opacity-40" onClick={() => void saveAll()}>
          <Download className="h-4 w-4 shrink-0" aria-hidden /><span aria-live="polite">{t(archiving ? 'archive.preparing' : downloadStarted ? 'action.downloadStarted' : canArchive ? 'archive.saveAll' : 'batch.saveAll')}</span>
        </button>
      </div>}
      <div className={cn('min-w-0', grouped && media && 'st-photo-grid grid grid-cols-2 gap-2')}>{children}</div>
    </m.div>
  );
}
