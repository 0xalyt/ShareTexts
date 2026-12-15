import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowUpDown, ChevronLeft, ChevronRight, CircleSlash, Plus, Users } from 'lucide-react';
import { useSession } from '../lib/SessionContext';
import { useI18n } from '../lib/i18n';
import { messageInDeviceTab } from '../lib/roomTabs';
import { Segmented } from './ui/Segmented';
import './device-tabs.css';
import { deviceIconFor } from './deviceIcons';
import { deriveDeviceConnection, deviceConnectionLabelKey } from '../lib/roomConnection';

/** Navigation, not connection lifetime: only the visible feed changes.
 * Transfers and each participant's link remain owned by SessionProvider. */
export function DeviceTabs({ onAddDevice }: { onAddDevice: () => void }) {
  const { t } = useI18n();
  const { session, peers, activeDeviceId, selectDeviceTab, readMessageIds, markDeviceMessagesRead } = useSession();
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const update = () => {
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      const offset = Math.min(max, Math.max(0, Math.abs(el.scrollLeft)));
      const left = getComputedStyle(el).direction === 'rtl' ? max - offset : offset;
      el.style.setProperty('--tab-fade-left', `${Math.min(32, left)}px`);
      el.style.setProperty('--tab-fade-right', `${Math.min(32, max - left)}px`);
      el.dataset.overflowLeft = String(left > 1);
      el.dataset.overflowRight = String(max - left > 1);
    };
    const reveal = () => {
      el.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      update();
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener('scroll', update, { passive: true });
    return () => { observer.disconnect(); el.removeEventListener('scroll', update); };
  }, [activeDeviceId]);
  const others = useMemo(() => peers.filter(peer => !peer.isSelf), [peers]);
  useEffect(() => {
    const markVisible = () => {
      if (document.visibilityState !== 'visible') return;
      markDeviceMessagesRead(session.messages.filter(message => messageInDeviceTab(message, activeDeviceId)).map(message => message.id));
    };
    markVisible();
    document.addEventListener('visibilitychange', markVisible);
    return () => document.removeEventListener('visibilitychange', markVisible);
  }, [activeDeviceId, session.messages, markDeviceMessagesRead]);
  const options = [{ value: 'all', label: <span className="device-tab-label"><Users size={16} aria-hidden />{t('tabs.all')}</span> }, ...others.map(peer => {
    const duplicates = others.filter(other => other.name === peer.name);
    const name = duplicates.length > 1 ? `${peer.name} ${duplicates.findIndex(other => other.id === peer.id) + 1}` : peer.name;
    const Icon = deviceIconFor(peer.platform);
    const unread = session.messages.filter(message => message.sender === 'partner' && message.senderParticipantId === peer.id && !readMessageIds.has(message.id)).length;
    const transferring = session.messages.some(message => messageInDeviceTab(message, peer.id) && message.attachment && ['sending', 'receiving', 'preparing', 'waiting', 'resuming'].includes(message.attachment.status ?? ''));
    const deviceState = deriveDeviceConnection(peer);
    const status = t(deviceConnectionLabelKey(peer));
    return { value: peer.id, ariaLabel: `${name}, ${status}${unread ? `, ${t('tabs.unread', { n: unread })}` : transferring ? `, ${t('tabs.transferring')}` : ''}`, label: <span className="device-tab-label" title={`${name} · ${status}`}>
      <Icon size={16} aria-hidden /><bdi className="device-tab-name">{name}</bdi>
      {unread > 0 ? <span className="device-tab-count" aria-hidden>{unread > 99 ? '99+' : unread}</span>
        : transferring ? <ArrowUpDown size={12} aria-hidden="true" />
        : deviceState === 'offline-terminal' ? <CircleSlash size={12} aria-hidden />
        : <span className="device-tab-dot" data-state={deviceState} data-connected={deviceState === 'live'} aria-hidden />}
    </span> };
  })];
  // In a two-device room this strip is pure duplication: "All devices" and
  // the single peer's tab are the same feed, and the header already names
  // that peer. Feed navigation earns its row only when a second peer makes
  // the feeds actually differ. Adding a device needs no redundant entry
  // here either — the devices sheet (one tap on the header) already carries
  // the same PairingMini the invite sheet was wrapping.
  if (others.length < 2) return null;
  return <div className="device-tabs-bar" data-testid="device-tabs-bar">
    <div className="device-tabs-viewport">
    <div ref={scroll} className="device-tabs-scroll">
      <Segmented options={options} value={activeDeviceId ?? 'all'} onChange={id => selectDeviceTab(id === 'all' ? null : id)}
        label={t('tabs.label')} id="device-tabs" testId="device-tabs" panelId={() => 'device-thread'} className="device-tabs" />
    </div>
    <span className="device-tabs-cue device-tabs-cue-left" aria-hidden><ChevronLeft size={16} /></span>
    <span className="device-tabs-cue device-tabs-cue-right" aria-hidden><ChevronRight size={16} /></span>
    </div>
    <button type="button" onClick={onAddDevice} className="device-tab-add press" aria-label={t('tabs.add')} title={t('tabs.add')} data-testid="add-device"><Plus size={18} aria-hidden /></button>
  </div>;
}
