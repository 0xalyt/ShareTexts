import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown, CircleSlash, Monitor, Plus, Smartphone, Users } from 'lucide-react';
import { useSession } from '../lib/SessionContext';
import { useI18n } from '../lib/i18n';
import { messageInDeviceTab } from '../lib/roomTabs';
import type { PeerDevice } from '../types';
import { Segmented } from './ui/Segmented';
import './device-tabs.css';
import { deviceIconFor } from './deviceIcons';

/** Navigation, not connection lifetime: only the visible feed changes.
 * Transfers and each participant's link remain owned by SessionProvider. */
export function DeviceTabs({ onAddDevice }: { onAddDevice: () => void }) {
  const { t } = useI18n();
  const { session, peers, activeDeviceId, selectDeviceTab } = useSession();
  const [read, setRead] = useState(() => new Set(session.messages.map(message => message.id)));
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const update = () => {
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      const offset = Math.min(max, Math.max(0, Math.abs(el.scrollLeft)));
      const left = getComputedStyle(el).direction === 'rtl' ? max - offset : offset;
      el.style.setProperty('--tab-fade-left', `${Math.min(16, left)}px`);
      el.style.setProperty('--tab-fade-right', `${Math.min(16, max - left)}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener('scroll', update, { passive: true });
    return () => { observer.disconnect(); el.removeEventListener('scroll', update); };
  }, []);
  const current = useMemo(() => peers.filter(peer => !peer.isSelf), [peers]);
  const lastSelected = useRef<{ roomId: string; peer: PeerDevice } | null>(null);
  const selected = current.find(peer => peer.id === activeDeviceId);
  if (selected && session.roomId) lastSelected.current = { roomId: session.roomId, peer: selected };
  // Never silently change a departed device's composer into a broadcast.
  // Keep that selected tab offline until the user chooses a destination.
  const absent = activeDeviceId && !selected && lastSelected.current?.roomId === session.roomId
    && lastSelected.current.peer.id === activeDeviceId ? lastSelected.current.peer : null;
  const others: PeerDevice[] = absent ? [...current, { ...absent, link: 'offline' }] : current;
  useEffect(() => {
    const markVisible = () => {
      if (document.visibilityState !== 'visible') return;
      setRead(previous => {
        const unread = session.messages.filter(message => !previous.has(message.id) && messageInDeviceTab(message, activeDeviceId));
        if (!unread.length) return previous;
        return new Set([...previous, ...unread.map(message => message.id)]);
      });
    };
    markVisible();
    document.addEventListener('visibilitychange', markVisible);
    return () => document.removeEventListener('visibilitychange', markVisible);
  }, [activeDeviceId, session.messages]);
  useEffect(() => {
    scroll.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }, [activeDeviceId]);
  const options = [{ value: 'all', label: <span className="device-tab-label"><Users size={16} aria-hidden />{t('tabs.all')}</span> }, ...others.map(peer => {
    const duplicates = others.filter(other => other.name === peer.name);
    const name = duplicates.length > 1 ? `${peer.name} ${duplicates.findIndex(other => other.id === peer.id) + 1}` : peer.name;
    const Icon = deviceIconFor(peer.platform);
    const unread = session.messages.filter(message => message.sender === 'partner' && message.senderParticipantId === peer.id && !read.has(message.id)).length;
    const transferring = session.messages.some(message => messageInDeviceTab(message, peer.id) && message.attachment && ['sending', 'receiving', 'preparing', 'waiting', 'resuming'].includes(message.attachment.status ?? ''));
    const status = t(peer.link === 'connected' ? 'picker.ready' : peer.link === 'offline' ? 'picker.offline' : peer.link === 'failed' ? 'picker.failed' : peer.link === 'none' ? 'picker.idle' : 'picker.connecting');
    return { value: peer.id, ariaLabel: `${name}, ${status}${unread ? `, ${t('tabs.unread', { n: unread })}` : ''}`, label: <span className="device-tab-label" title={`${name} · ${status}`}>
      <Icon size={16} aria-hidden /><bdi className="device-tab-name">{name}</bdi>
      {unread > 0 ? <span className="device-tab-count" aria-hidden>{unread > 99 ? '99+' : unread}</span>
        : transferring ? <ArrowUpDown size={12} aria-label={t('tabs.transferring')} />
        : peer.link === 'offline' || peer.link === 'failed' ? <CircleSlash size={12} aria-hidden />
        : <span className="device-tab-dot" data-connected={peer.link === 'connected'} aria-hidden />}
    </span> };
  })];
  return <div className="device-tabs-bar" data-testid="device-tabs-bar">
    <div ref={scroll} className="device-tabs-scroll">
      <Segmented options={options} value={activeDeviceId ?? 'all'} onChange={id => selectDeviceTab(id === 'all' ? null : id)}
        label={t('tabs.label')} id="device-tabs" testId="device-tabs" panelId={() => 'device-thread'} className="device-tabs" />
    </div>
    <button type="button" onClick={onAddDevice} className="device-tab-add press" aria-label={t('tabs.add')} title={t('tabs.add')} data-testid="add-device"><Plus size={18} aria-hidden /></button>
  </div>;
}

/** A quiet, explicitly illustrative glimpse of the real room navigation. */
export function DeviceTabsPreview() {
  const { t } = useI18n();
  return <div className="device-tabs-preview" data-testid="device-tabs-preview">
    <div className="device-tabs-example" aria-hidden>
      <span><Users size={16} />{t('tabs.all')}</span>
      <span className="device-tabs-example-active"><Smartphone size={16} />{t('tabs.phone')}<i /></span>
      <span><Monitor size={16} />{t('tabs.computer')}</span>
    </div>
    <h3>{t('tabs.previewTitle')}</h3>
    <p>{t('tabs.previewBody')}</p>
  </div>;
}
