import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Copy, Share2 } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { copyText } from '../lib/clipboard';
import type { MessageTextPart } from '../lib/messageTextParts';

const TextPart: React.FC<{ part: MessageTextPart; tabIndex?: number; selecting: boolean }> = ({ part, tabIndex, selecting }) => {
  const { t } = useI18n();
  const [status, setStatus] = useState<'copied' | 'failed' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    const ok = await copyText(part.text);
    clearTimeout(timer.current);
    setStatus(ok ? 'copied' : 'failed');
    timer.current = setTimeout(() => setStatus(null), 2000);
  };
  const label = status === 'failed' ? t('composer.copyFailed') : status === 'copied' ? t('action.copied') : t('action.copy');
  return <li data-testid="message-text-part" className="flex min-w-0 items-start gap-1 py-2 first:pt-0 last:pb-0" onContextMenu={event => event.stopPropagation()}>
    <div className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]" style={{ unicodeBidi: 'plaintext' }}>
      {part.url && !selecting
        ? <a href={part.url} target="_blank" rel="noopener noreferrer" tabIndex={tabIndex} className="block min-h-11 py-2 underline underline-offset-2">{part.text}</a>
        : part.text}
      <span role="status" className="sr-only">{status === 'failed' ? t('composer.copyFailed') : status === 'copied' ? label : ''}</span>
    </div>
    {!selecting && <div className="flex shrink-0">
      <button type="button" tabIndex={tabIndex} data-testid="copy-text-part" aria-label={label} title={label} onClick={() => { void copy(); }} className="press flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08]">
        {status === 'failed' ? <AlertCircle className="h-4 w-4" aria-hidden /> : status === 'copied' ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
      </button>
      {typeof navigator.share === 'function' && <button type="button" tabIndex={tabIndex} data-testid="share-text-part" aria-label={t('action.share')} title={t('action.share')} onClick={() => { void navigator.share({ text: part.text }).catch(() => {}); }} className="press flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08]">
        <Share2 className="h-4 w-4" aria-hidden />
      </button>}
    </div>}
  </li>;
};

export function MessageTextParts({ parts, tabIndex, selecting }: { parts: MessageTextPart[]; tabIndex?: number; selecting: boolean }) {
  return <ol className="m-0 list-none divide-y divide-current/10 whitespace-normal p-0">{parts.map((part, index) => <TextPart key={index} part={part} tabIndex={tabIndex} selecting={selecting} />)}</ol>;
}
