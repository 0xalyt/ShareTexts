import React from 'react';
import { Infinity as InfinityIcon } from 'lucide-react';
import { useSession } from '../lib/SessionContext';
import { useI18n } from '../lib/i18n';
import { StandardSwitch } from './StandardSwitch';
import { hapticTick } from '../lib/haptics';
import { cn } from '../lib/utils';

/**
 * StayConnectedToggle — flips the room-wide "keep this room alive" promise.
 *
 * Both seated devices render this control; the server is the source of truth
 * and echoes the new state to the WHOLE room (stay_connected_state), so the
 * two badges can never disagree. The switch itself waits for the server's
 * acknowledgement: a promise the service did not accept must not be painted.
 *
 * The room is exempt from the ordinary idle sweep. When both devices are
 * gone, the empty room still has a bounded server lifetime (30 days); the
 * hint says that plainly instead of promising forever. The switch lives in
 * the connection details sheet (ChatView) and the desktop summary pane.
 */
export function StayConnectedToggle({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { session, setStayConnected } = useSession();
  const { t } = useI18n();
  const on = session.stayConnected;
  const [pending, setPending] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const lastServerTruth = React.useRef(on);
  React.useEffect(() => {
    if (lastServerTruth.current === on) return;
    lastServerTruth.current = on;
    // A room echo from either device is newer truth than this control's last
    // local attempt. Never leave stale failure copy contradicting a switch
    // the server has since confirmed.
    setPending(false);
    setFailed(false);
  }, [on]);
  const change = (next: boolean) => {
    if (pending || next === on) return;
    hapticTick();
    setFailed(false);
    setPending(true);
    void setStayConnected(next)
      .then(ok => { if (!ok) setFailed(true); })
      .finally(() => setPending(false));
  };
  const hint = failed ? t('stay.error') : pending ? t('stay.updating') : on ? t('stay.hintOn') : t('stay.hint');

  return (
    /* A SETTINGS ROW, not a card: it lives inside the details card, and a
       bordered tile inside a bordered tile was reading as a second panel
       wrapped around a switch (the "why is there a box in my box" look).
       The whole row is the target — thumb, label and switch — because a
       26px-tall switch on a phone is the kind of control people miss by
       8px, and a missed tap on a room-lifetime setting is expensive. */
    <div
      className={cn(
        'group flex items-center gap-3 min-h-[56px] px-1 py-2.5',
        className
      )}
    >
      {/* The label half is a SECOND, larger tap target for the same state.
          It is aria-hidden and untabbable on purpose: the switch beside it is
          the one control a screen reader (or the keyboard) ever meets, so the
          duplicate can never announce the setting twice. */}
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => change(!on)}
        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-[12px] text-left outline-none"
      >
        <span
          className={cn(
            'shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-[background-color,color] duration-300 ease-out',
            on
              ? 'bg-ember/[0.12] text-ember dark:bg-ember/20 dark:text-ember-400'
              : 'bg-black/[0.055] text-apple-ink-muted dark:bg-white/[0.07] dark:text-white/65'
          )}
        >
          <InfinityIcon className="w-[18px] h-[18px]" strokeWidth={2} />
        </span>
        <span className="flex flex-col min-w-0 leading-tight">
          <span className="st-label text-apple-ink dark:text-white">{t('stay.title')}</span>
          {/* The hint never hides: this line IS the comprehension of what the
              switch does — the compact rail is exactly where a first-time user
              meets the toggle, and a bare switch with no words is precisely the
              "what does this even do" failure the owner hit. State-aware copy:
              off explains the promise, on confirms it and says where to return. */}
          <span
            role={failed || pending ? 'status' : undefined}
            data-testid={failed ? 'stay-error' : undefined}
            className={cn(
              'mt-0.5 text-[12px] font-medium leading-snug',
              failed ? 'text-status-danger' : 'text-apple-ink-muted dark:text-white/65'
            )}
          >
            {hint}
          </span>
        </span>
      </button>
      {/* THE standard switch — ThemeToggle's geometry, one silhouette app-wide.
          It keeps its own drag/tap handling; the row only adds a second, larger
          way in, so both work and neither steals the other's gesture. */}
      <StandardSwitch
        checked={on}
        disabled={pending}
        onChange={change}
        ariaLabel={t('stay.title')}
        testId="stay-connected-toggle"
      />
    </div>
  );
}

/**
 * StayBadge — quiet header chip shown while the room's Stay Connected promise
 * is live. Purely informational; the toggle in the details sheet manages it.
 */
export function StayBadge({ className, onOpenDetails }: { className?: string; onOpenDetails?: () => void }) {
  const { session } = useSession();
  const { t } = useI18n();
  if (!session.stayConnected) return null;
  const chip = (
    <span
      role="status"
      aria-label={t('stay.badge')}
      title={t('stay.badge')}
      data-testid="stay-badge"
      className={cn(
        'shrink-0 w-7 h-7 rounded-full flex items-center justify-center bg-ember/10 dark:bg-azure-400/15 text-ember dark:text-azure-400',
        className
      )}
    >
      <InfinityIcon className="w-3.5 h-3.5" strokeWidth={2} aria-hidden />
    </span>
  );
  // Wrapped in a real button when the header can open the details sheet:
  // keyboard/touch users get a 44px target and an obvious path to the toggle.
  if (!onOpenDetails) return chip;
  return (
    <button
      type="button"
      onClick={onOpenDetails}
      aria-label={t('stay.badge')}
      title={t('stay.badge')}
      data-testid="stay-badge"
      className="shrink-0 w-11 h-11 -m-2 flex items-center justify-center rounded-full active:scale-[0.97] transition-transform"
    >
      <span
        className="w-7 h-7 rounded-full flex items-center justify-center bg-ember/10 dark:bg-azure-400/15 text-ember dark:text-azure-400"
      >
        <InfinityIcon className="w-3.5 h-3.5" strokeWidth={2} aria-hidden />
      </span>
    </button>
  );
}
