import type { FolderArchivePlan } from '../lib/folderArchiveTypes';
import { formatBytes } from '../lib/utils';
import { useI18n } from '../lib/i18n';
import { useMotionPreference } from '../lib/useMotionPreference';
import { Sheet } from './ui/Sheet';

export type FolderArchivePhase = 'scanning' | 'review' | 'building';

function PathList({ title, paths }: { title: string; paths: string[] }) {
  const { t } = useI18n();
  if (!paths.length) return null;
  const shown = paths.slice(0, 3);
  return (
    <div className="rounded-[12px] bg-black/[0.035] dark:bg-white/[0.055] px-3 py-2.5 text-left">
      <p className="text-[13px] font-medium text-apple-ink dark:text-white">{title}</p>
      <ul className="mt-1 space-y-1 text-[12px] leading-snug text-apple-ink-muted dark:text-white/65">
        {shown.map((path, index) => <li key={`${index}:${path}`} dir="auto" className="truncate">{path}</li>)}
      </ul>
      {paths.length > shown.length && (
        <p className="mt-1 text-[12px] font-medium text-apple-ink-muted dark:text-white/65">
          {t('folder.more', { count: paths.length - shown.length })}
        </p>
      )}
    </div>
  );
}

/** The explicit gate between picking a folder and reading its bytes. The
 *  first state already knows count and byte total; generation starts only
 *  from the primary button in the review state. */
export function FolderArchiveSheet({
  open,
  phase,
  plan,
  scanIssues,
  progress,
  onConfirm,
  onCancel,
  returnFocusTo,
}: {
  open: boolean;
  phase: FolderArchivePhase;
  plan: FolderArchivePlan | null;
  scanIssues: string[];
  progress: { done: number; total: number };
  onConfirm: () => void;
  onCancel: () => void;
  returnFocusTo: () => HTMLElement | null;
}) {
  const { t, tCount } = useI18n();
  const reducedMotion = useMotionPreference();
  const building = phase === 'building';
  const scanning = phase === 'scanning';
  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
  const invalidPaths = plan?.skippedInvalid.map((item) => item.path) ?? [];
  const largePaths = plan?.skippedLarge.map((item) => item.path) ?? [];
  const blocked = Boolean(plan && !plan.canBuild && !scanning);

  return (
    <Sheet
      open={open}
      onClose={onCancel}
      returnFocusTo={returnFocusTo}
      label={t('folder.title')}
      maxWidth={420}
      z={100}
      closeButton={false}
      scroll="panel"
      dismissable={!building}
      testId="folder-archive-sheet"
    >
      <div className="px-6 pt-1 sm:pt-4 pb-4">
        <h3 className="text-center text-[17px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">
          {t('folder.title')}
        </h3>

        <div className="mt-4 space-y-3" aria-live={building ? 'off' : 'polite'}>
          {scanning ? (
            <p className="text-center text-[15px] text-apple-ink-muted dark:text-white/65">{t('folder.scanning')}</p>
          ) : plan && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-[12px] bg-black/[0.035] dark:bg-white/[0.055] px-3 py-2.5">
                  <p className="text-[12px] text-apple-ink-muted dark:text-white/60">{t('folder.files')}</p>
                  <p className="mt-0.5 text-[16px] font-medium text-apple-ink dark:text-white tnum">{plan.sourceFileCount}</p>
                </div>
                <div className="rounded-[12px] bg-black/[0.035] dark:bg-white/[0.055] px-3 py-2.5">
                  <p className="text-[12px] text-apple-ink-muted dark:text-white/60">{t('folder.totalSize')}</p>
                  <p className="mt-0.5 text-[16px] font-medium text-apple-ink dark:text-white tnum">{formatBytes(plan.sourceBytes)}</p>
                </div>
              </div>
              <p className="sr-only">{tCount('archive.summary', plan.sourceFileCount, { name: plan.archiveName, size: formatBytes(plan.sourceBytes) })}</p>
              <p className="text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">
                {t('folder.archiveSummary', { name: plan.archiveName, size: formatBytes(plan.estimatedArchiveBytes) })}
              </p>
              {plan.empty && <p role="alert" className="text-[13px] font-medium text-status-danger">{t('folder.empty')}</p>}
              {plan.archiveTooLarge && (
                <p role="alert" className="text-[13px] font-medium text-status-danger">
                  {t('folder.tooLarge', { size: formatBytes(plan.estimatedArchiveBytes), limit: formatBytes(plan.maxArchiveBytes) })}
                </p>
              )}
              {plan.countOverflow > 0 && (
                <p role="alert" className="text-[13px] font-medium text-status-danger">
                  {t('folder.tooMany', { max: plan.maxEntries })}
                </p>
              )}
              {largePaths.length > 0 && <PathList title={t('folder.skippedLarge', { limit: formatBytes(plan.maxFileBytes) })} paths={largePaths} />}
              {invalidPaths.length > 0 && <PathList title={t('folder.skippedUnsafe')} paths={invalidPaths} />}
              {scanIssues.length > 0 && <PathList title={t('folder.skippedUnreadable')} paths={scanIssues} />}
            </>
          )}

          {building && (
            <div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-1.5 overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.09]"
              >
                <div
                  className={reducedMotion
                    ? 'h-full rounded-full bg-ember-ink origin-left'
                    : 'h-full rounded-full bg-ember-ink origin-left transition-transform duration-150'}
                  style={{ transform: `scaleX(${Math.max(0.01, percent / 100)})` }}
                />
              </div>
              <p className="mt-2 text-center text-[13px] font-medium text-apple-ink-muted dark:text-white/65 tnum">
                {t('folder.building', { percent })}
              </p>
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-col-reverse sm:flex-col gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="w-full min-h-[46px] rounded-[12px] bg-black/[0.045] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/[0.11] text-[15px] font-medium text-apple-ink dark:text-white transition-colors active:scale-[0.97]"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            data-autofocus
            disabled={scanning || building || blocked}
            onClick={onConfirm}
            className="w-full min-h-[46px] rounded-[12px] bg-ember-ink hover:bg-ember-ink-hover text-[15px] font-medium text-white transition-colors active:scale-[0.97] disabled:opacity-50 disabled:hover:bg-ember-ink"
          >
            {building ? t('folder.building', { percent }) : t('folder.confirm')}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
