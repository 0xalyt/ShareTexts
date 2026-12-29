import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/lib/i18n';
import { RoomTransferPill } from '../src/components/RoomTransferPill';
import { GlobalTransferPill } from '../src/components/GlobalTransferPill';
import type { Attachment, ChatMessage } from '../src/types';
import { advanceTransferActivity as next, summarizeActiveTransfers, transferActivitySummary as summary } from '../src/lib/roomTransferActivity';
import { senderProgressChunks, type SendProgress } from '../src/lib/transferShared';
import { formatTransferTitle } from '../src/lib/roomBadge';
import { isInAppRoute } from '../src/lib/navigation';

const file = (id: string, status: Attachment['status'], progress = 0, size = 100): ChatMessage => ({
  id, sender: 'me', text: '', timestamp: 0,
  attachment: { id, name: `${id}.bin`, size, type: 'file', mimeType: 'application/octet-stream', status, progress },
});
const old = file('old', 'complete', 1);
assert.deepEqual(next([], [old], new Set(['old'])), [], 'Restored history must not announce completion');
const restoring = { ...file('restored', 'restoring'), sender: 'partner' as const };
const localRestore = next([], [restoring], new Set(['restored']));
assert.deepEqual(localRestore, [], 'Reading saved bytes from disk is not a new transfer');
assert.deepEqual(next(localRestore, [{ ...restoring, attachment: { ...restoring.attachment!, status: 'complete', progress: 1 } }], new Set(['restored'])), [], 'Finishing a local restore must not leave a completion receipt');
assert.equal(next([], [{ ...restoring, attachment: { ...restoring.attachment!, status: 'receiving' } }], new Set(['restored'])).length, 1, 'An actual resend of a restored file is new transfer activity');
const a = file('a', 'sending', 0.5, 900);
const b = file('b', 'receiving', 0.5, 100);
let activity = next([], [old, a, b], new Set(['old']));
assert.equal(activity.length, 2);
assert.equal(summary(activity).percent, 50);
const finishedB = file('b', 'complete', 1, 100);
activity = next(activity, [old, a, finishedB], new Set(['old', 'a', 'b']));
assert.equal(summary(activity).percent, 55, 'Completed siblings remain in byte-weighted progress');
assert.equal(summary(activity).complete, false);
assert.equal(summary([file('last', 'sending', 1)]).percent, 99, '100% bytes is not completion');
activity = next(activity, [old, file('a', 'complete', 1, 900), finishedB], new Set(['old', 'a', 'b']));
assert.equal(summary(activity).complete, true);
assert.equal(summary(activity).percent, 100);
activity = next(activity, [old, ...activity, file('c', 'complete', 1)], new Set(['old', 'a', 'b']));
assert.deepEqual(activity.map(message => message.id), ['c'], 'Even instant transfers replace the old receipt');
assert.equal(summary([file('a', 'failed')]).complete, false);
assert.equal(summary([file('a', 'cancelled')]).problem, true);
assert.equal(summary([file('a', 'paused', 0.5)]).pending, 1);
assert.equal(summary([file('a', 'interrupted', 0.5)]).problem, true);
assert.equal(summary([file('a', 'sending', NaN)]).percent, 0);
assert.equal(summary([file('a', 'sending', -1)]).percent, 0);
assert.equal(summary([file('a', 'sending', 2)]).percent, 99);
const fanout = file('fanout', 'sending', 0.5);
fanout.attachment!.recipients = [
  { recipientId: 'one', state: 'sent', progress: 1 },
  { recipientId: 'two', state: 'failed', progress: 0 },
  { recipientId: 'three', state: 'sending', progress: 0.5 },
];
assert.equal(summary([fanout]).problem, true, 'Partial failure cannot look like an ordinary active send');
assert.equal(summary([fanout]).complete, false);
assert.equal(summary([fanout, file('small', 'complete', 1)]).percent, 62, 'Fan-out weights each copy');
assert.deepEqual(next([], [old, a], new Set(['old', 'a'])), [a], 'In-flight work is visible on mount');
assert.deepEqual(next([], [old], new Set(['old'])), [], 'Dismissed receipts stay dismissed');
assert.deepEqual(next([a], [], new Set(['a'])), [], 'Removing a message removes its activity');
const renderPill = (activity: ChatMessage[]) => renderToStaticMarkup(createElement(I18nProvider, {
  children: createElement(RoomTransferPill, { activity, onDismiss: () => {}, onReveal: () => {} }),
}));
const mixedMarkup = renderPill([a, file('cancelled', 'cancelled')]);
assert.match(mixedMarkup, /Needs attention/, 'Partial cancellation must not label the entire moving batch Cancelled');
assert.match(mixedMarkup, /role="progressbar"/, 'Cancelling a sibling must not hide continuing progress');
assert.match(mixedMarkup, /aria-valuenow="45"/, 'Continuing progress remains accessible during partial failure');
assert.doesNotMatch(renderPill([a, finishedB]), /1 transfers in progress/, 'One remaining transfer must not use a plural label');

// Workspace-level transfer summary, GlobalTransferPill, tab title, and in-app navigation routes
assert.equal(summarizeActiveTransfers([old]), null, 'Completed history produces no active workspace transfer');
const upSummary = summarizeActiveTransfers([old, file('u1', 'sending', 0.42, 1000)]);
assert.ok(upSummary && upSummary.direction === 'up' && upSummary.percent === 42 && upSummary.pending === 1 && !upSummary.problem);
const downMsg: ChatMessage = { ...file('d1', 'receiving', 0.65, 1000), sender: 'partner' };
const bothSummary = summarizeActiveTransfers([file('u1', 'sending', 0.35, 1000), downMsg]);
assert.ok(bothSummary && bothSummary.direction === 'both' && bothSummary.percent === 50 && bothSummary.pending === 2);
const pausedSummary = summarizeActiveTransfers([file('p1', 'paused', 0.5, 1000)]);
assert.ok(pausedSummary && pausedSummary.problem && pausedSummary.status === 'paused');

assert.equal(formatTransferTitle(upSummary!), '↑ 42% · ShareTexts');
assert.equal(formatTransferTitle(bothSummary!), '⇅ 50% · ShareTexts');
assert.equal(formatTransferTitle(pausedSummary!), '⏸ Transfer paused · ShareTexts');
assert.equal(formatTransferTitle({ pending: 1, percent: 20, direction: 'down', problem: true, status: 'interrupted' }), '! Needs attention · ShareTexts');

const globalMarkup = renderToStaticMarkup(createElement(I18nProvider, {
  children: createElement(GlobalTransferPill, { transfer: upSummary!, roomLabel: 'MacBook', onReturn: () => {} }),
}));
assert.match(globalMarkup, /data-testid="global-transfer-pill"/);
assert.match(globalMarkup, /data-state="active"/);
assert.match(globalMarkup, /aria-valuenow="42"/);
assert.match(globalMarkup, /u1\.bin/);

for (const route of ['/', '/docs', '/about', '/privacy', '/terms', '/changelog', '/space/create', '/space/join', '/space/12345678-1234-1234-1234-1234567890ab']) {
  assert.equal(isInAppRoute(route), true, `Expected ${route} to stay in-app`);
}
for (const externalRoute of ['/guides', '/guides/iphone-to-windows', '/s/abcdef12', '/not-a-route']) {
  assert.equal(isInAppRoute(externalRoute), false, `Expected ${externalRoute} to use normal navigation`);
}

const prog = (sentUpTo: number, acked: number, total = 100): SendProgress => ({ sentUpTo, acked, total, updatedAt: 0 });
assert.equal(senderProgressChunks(prog(10, 0, 100), true), 10, 'local dispatch moves the bar before the first ack');
assert.equal(senderProgressChunks(prog(100, 0, 100), true), 99, 'full local send without acks stops at 99%');
assert.equal(senderProgressChunks(prog(100, 100, 100), true), 100, 'fully acked grid reaches 100%');
assert.equal(senderProgressChunks(prog(50, 60, 100), true), 60, 'acks reconcile upward');
assert.equal(senderProgressChunks(prog(80, 40, 100), true), 80, 'acks do not pull the bar backward');

console.log('PASS transfer activity: lifecycle, batches, fan-out, interruptions, invalid progress, restored history, off-room continuity');
