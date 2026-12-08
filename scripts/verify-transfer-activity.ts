import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/lib/i18n';
import { RoomTransferPill } from '../src/components/RoomTransferPill';
import type { Attachment, ChatMessage } from '../src/types';
import { advanceTransferActivity as next, transferActivitySummary as summary } from '../src/lib/roomTransferActivity';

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
const partial = file('partial', 'cancelled', 0.5);
partial.attachment!.recipients = [
  { recipientId: 'one', state: 'sent', progress: 1 },
  { recipientId: 'two', state: 'cancelled', progress: 0 },
];
assert.match(renderPill([partial]), /Sent to 1 of 2 devices/, 'A declined copy must not erase the successful copy from the dock');
const partialFailure = { ...partial, attachment: { ...partial.attachment!, status: 'failed' as const, recipients: [
  { recipientId: 'one', state: 'sent' as const, progress: 1 },
  { recipientId: 'two', state: 'failed' as const, progress: 0 },
] } };
assert.match(renderPill([partialFailure]), /Sent to 1 of 2 devices/, 'A failed copy uses the same partial result as the card');
assert.match(renderPill([file('cancelled', 'cancelled')]), />Cancelled</, 'A wholly cancelled transfer stays cancelled');
console.log('PASS transfer activity: lifecycle, batches, fan-out, interruptions, invalid progress, restored history');
