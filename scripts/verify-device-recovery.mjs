import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise the real engine with synchronous React refs and an in-memory
// IndexedDB boundary. No browser, signaling service, or real sockets.
const bundle = await build({
  stdin: { contents: "export { useMessageEngine } from './src/lib/session/messageEngine'; export { TransferInterruptedError } from './src/lib/webrtc'; export { messageState } from './src/lib/itemState'; export { roomRoster } from './src/lib/roomRoster'; export { transferSpeedLegs, combinedTransferSpeed } from './src/lib/speedEngine';", resolveDir: process.cwd() },
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(process.cwd() + '/package.json')});` },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
  define: { 'import.meta.env': JSON.stringify({ VITE_SIGNALING_URL: 'http://localhost:8787', DEV: true }) },
  plugins: [{ name: 'engine-boundaries', setup(builder) {
    builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'engine-test' }));
    builder.onResolve({ filter: /transferStore(Lazy)?$/ }, () => ({ path: 'storage', namespace: 'engine-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'engine-test' }, ({ path }) => ({ contents: path === 'react'
      ? 'export const useRef=value=>({current:value}); export const useCallback=fn=>fn; export const useEffect=()=>{}; export const startTransition=fn=>fn();'
      : 'export const saveSendable=async(id,file)=>{await globalThis.__writeGate;globalThis.__sendables.set(id,file)}; export const getSendable=async id=>{await globalThis.__readGate;return globalThis.__sendables.get(id)??null}; export const deleteSendable=async id=>globalThis.__sendables.delete(id); export const saveTransferState=async()=>{}; export const deleteTransferState=async()=>{}; export const saveReceivedFile=async()=>{}; export const getReceivedFile=async()=>null; export const deleteReceivedFile=async()=>{};'
        + 'const __rows=new Map();const __cursors=new Map();'
        + 'export const enqueueMessageOutbox=async({roomId,recipientId,messageId,payloadForSeq})=>{const scope=roomId+\x27:\x27+recipientId;const key=scope+\x27:\x27+messageId;const ex=__rows.get(key);if(ex)return{ok:true,seq:ex.seq,baseSeq:ex.baseSeq,key,alreadyQueued:true};const seq=__cursors.get(scope)??1;__cursors.set(scope,seq+1);const payload=payloadForSeq(seq,1);__rows.set(key,{key,roomId,recipientId,messageId,payload,seq,baseSeq:1,state:\x27queued\x27,attempts:0,bytes:payload.length,createdAt:Date.now(),updatedAt:Date.now(),expiresAt:Date.now()+6048e5});return{ok:true,seq,baseSeq:1,key}};'
        + 'export const listMessageOutbox=async(roomId,recipientId)=>[...__rows.values()].filter(r=>r.roomId===roomId&&(!recipientId||r.recipientId===recipientId)).sort((a,b)=>a.seq-b.seq);'
        + 'export const writeMessageOutboxState=async(key,patch)=>{const r=__rows.get(key);if(!r)return null;Object.assign(r,patch);return r};'
        + 'export const deleteMessageOutbox=async key=>{__rows.delete(key)};'
        + 'export const sweepExpiredMessageOutbox=async()=>[];'
        + 'export const deleteMessageOutboxRoom=async()=>{};'
        + 'export const advanceMessageOutboxBase=async()=>1;'
        + 'export const rememberMessageInbox=async()=>\x27new\x27;'
        + 'export const getMessageInboxCursor=async()=>1;'
        + 'export const advanceMessageInboxCursor=async()=>{};'
        + 'export const sweepExpiredMessageInbox=async()=>{};'
        + 'export const deleteMessageInboxRoom=async()=>{};'
        + 'export const deleteOpfsReceiveState=async()=>{};'
        + 'export const getOpfsReceiveState=async()=>null;'
        + 'export const saveOpfsReceiveState=async()=>{};'
        + 'export const sweepExpiredOpfsReceiveStates=async()=>{};' }));
  } }],
});
const { useMessageEngine, TransferInterruptedError, messageState, roomRoster, transferSpeedLegs, combinedTransferSpeed } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
globalThis.__sendables = new Map();
const peer = id => ({
  boundId: id, frames: [], bytes: [], reactions: [],
  isDestroyed: () => false, ensureOpen: async () => true,
  send: async function(frame) { this.frames.push(JSON.parse(frame)); },
  sendFile: async function(file, id) { this.bytes.push({ file, id }); },
  resumeTransfer: async function(frame, file, id) { this.frames.push(JSON.parse(frame)); this.bytes.push({ file, id }); },
  sendFileHash() {}, sendReaction(...args) { this.reactions.push(args); },
  isSendLoopActive: () => false, isReady: () => false, hasConfidentDirectChannel: () => true, cancels: [], cancelTransfer(id) { this.cancels.push(id); },
  pauses: [], resumes: [],
  pauseTransfer(id) { this.pauses.push(id); }, resumeTransferById(id) { this.resumes.push(id); },
  expected: [], expectBinaryTransfer(id, total) { this.expected.push({ id, total }); },
});
const laptop = peer('laptop'), tablet = peer('tablet');
let primaryPeer = laptop;
let session = { messages: [] };
const engine = (classic = false, recipientIds = ['tablet']) => {
  const renderMessages = session.messages;
  const instance = useMessageEngine({
    getRoomId: () => 'private-test', getMessages: () => session.messages,
    getRenderMessages: () => renderMessages, getPeer: () => primaryPeer,
    getRecipients: () => classic ? [] : recipientIds, ensureLink: async () => true,
    setSession: update => { session = update(session); }, sendSeenWhenVisible() {},
  });
  instance.setPcm({ get: id => id === 'tablet' ? tablet : laptop });
  instance.wirePeerHandlers(laptop); instance.wirePeerHandlers(tablet);
  return instance;
};
const fanoutSpeedAttachment = {
  id: 'logical-share', size: 1000, progress: 0.625,
  recipients: [
    { recipientId: 'laptop', state: 'sent', progress: 1 },
    { recipientId: 'tablet', state: 'sending', progress: 0.25 },
  ],
  transferIds: { laptop: 'wire-laptop', tablet: 'wire-tablet' },
};
assert.deepEqual(transferSpeedLegs(fanoutSpeedAttachment, null).map(leg => leg.id), ['wire-tablet'], 'the room-wide readout must use only unfinished wire legs');
assert.deepEqual(transferSpeedLegs(fanoutSpeedAttachment, 'tablet').map(leg => leg.id), ['wire-tablet'], 'a focused moving device must use its own wire id');
assert.deepEqual(transferSpeedLegs(fanoutSpeedAttachment, 'laptop'), [], 'a focused completed device must not inherit a neighbour’s speed');
const aggregate = combinedTransferSpeed([
  { id: 'a', progress: 0.5, size: 1000 },
  { id: 'b', progress: 0.25, size: 1000 },
], id => ({ bytesPerSec: id === 'a' ? 100 : 300, etaSec: null }));
assert.equal(aggregate.bytesPerSec, 400, 'fan-out throughput must sum simultaneous wire legs');
assert.equal(aggregate.etaSec, 4, 'fan-out ETA must cover all unfinished byte copies');
console.log('PASS fan-out speed legs stay scoped to their recipient wire ids');

{
  session.messages = [];
  engine(true);
  const bareMetadataId = crypto.randomUUID();
  laptop.onMessage(JSON.stringify({ id: 'bare-metadata-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: bareMetadataId, type: 'file', name: 'bare.bin', size: 1, mimeType: 'application/octet-stream', status: 'sending', progress: 0,
  } }));
  assert.equal(session.messages[0].attachment.status, 'waiting', 'file metadata alone must not claim byte movement');
}
{
  session.messages = [];
  engine(true);
  const earlyWaitingId = crypto.randomUUID();
  laptop.onFileOffer({ transferId: earlyWaitingId, name: 'early.bin', size: 1, mimeType: 'application/octet-stream' }, () => {});
  laptop.onMessage(JSON.stringify({ id: 'early-offer-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: earlyWaitingId, type: 'file', name: 'early.bin', size: 1, mimeType: 'application/octet-stream', status: 'sending', progress: 0,
  } }));
  assert.equal(session.messages[0].attachment.status, 'waiting', 'an offer that overtakes its metadata still makes the bubble wait');
  // Pairing is the consent: the receiver's answer is immediate, so the
  // bubble must NOT carry a consent-era answer wait — it rests in the
  // honest generic wait until queue or byte proof arrives. 'answer' as a
  // waiting reason survives only on the sender side of the wire.
  assert.equal(session.messages[0].attachment.waitingReason, undefined, 'an overtaken offer waits generically — consent is instant, not a pending question');
}
{
  session.messages = [];
  engine(true);
  const earlyDeclineId = crypto.randomUUID();
  laptop.onFileOffer({ transferId: earlyDeclineId, name: 'declined.bin', size: 1, mimeType: 'application/octet-stream' }, () => {});
  laptop.onFileOfferEnd(earlyDeclineId, false, 'declined');
  laptop.onMessage(JSON.stringify({ id: 'early-decline-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: earlyDeclineId, type: 'file', name: 'declined.bin', size: 1, mimeType: 'application/octet-stream', status: 'sending', progress: 0,
  } }));
  assert.equal(session.messages[0].attachment.status, 'cancelled', 'a decline that overtakes its metadata still cancels the bubble');
  assert.equal(session.messages[0].attachment.note, 'offer-declined', 'an overtaken decline keeps its truthful terminal reason when metadata arrives');
}
{
  session.messages = [];
  engine(true);
  const earlyQueueId = crypto.randomUUID();
  laptop.onFileOffer({ transferId: earlyQueueId, name: 'queued.bin', size: 1, mimeType: 'application/octet-stream' }, () => {});
  laptop.onFileOfferEnd(earlyQueueId, true);
  laptop.onFileQueueWait(earlyQueueId);
  laptop.onMessage(JSON.stringify({ id: 'early-queue-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: earlyQueueId, type: 'file', name: 'queued.bin', size: 1, mimeType: 'application/octet-stream', status: 'sending', progress: 0,
  } }));
  assert.equal(session.messages[0].attachment.status, 'waiting', 'an accepted queue wait that overtakes its metadata must not become fake receiving');
  assert.equal(session.messages[0].attachment.waitingReason, 'queue', 'an overtaken queue wait keeps its queue reason when metadata arrives');
}
{
  session.messages = [];
  engine(true);
  const earlyMovementId = crypto.randomUUID();
  laptop.onFileOffer({ transferId: earlyMovementId, name: 'moving.bin', size: 1, mimeType: 'application/octet-stream' }, () => {});
  laptop.onFileOfferEnd(earlyMovementId, true);
  laptop.onFileQueueWait(earlyMovementId);
  laptop.onQueuedSendStart(earlyMovementId);
  laptop.onMessage(JSON.stringify({ id: 'early-movement-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: earlyMovementId, type: 'file', name: 'moving.bin', size: 1, mimeType: 'application/octet-stream', status: 'waiting', progress: 0,
  } }));
  assert.equal(session.messages[0].attachment.status, 'receiving', 'a queue start that overtakes its metadata must not be rewritten as queued');
  assert.equal(session.messages[0].attachment.waitingReason, undefined, 'movement clears the queue-wait reason when metadata arrives');
}
{
  session.messages = [];
  engine(true);
  const earlyCancelId = crypto.randomUUID();
  laptop.onFileOffer({ transferId: earlyCancelId, name: 'cancelled.bin', size: 1, mimeType: 'application/octet-stream' }, () => {});
  laptop.onFileOfferEnd(earlyCancelId, true);
  laptop.onCancel(earlyCancelId, 'cancelled');
  laptop.onMessage(JSON.stringify({ id: 'early-cancel-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: earlyCancelId, type: 'file', name: 'cancelled.bin', size: 1, mimeType: 'application/octet-stream', status: 'waiting', progress: 0,
  } }));
  assert.equal(session.messages[0].attachment.status, 'cancelled', 'a cancel that overtakes its metadata must not be rewritten as waiting');
}
{
  session.messages = [];
  engine(true);
  const earlyCompleteId = crypto.randomUUID();
  const previousWindow = globalThis.window;
  globalThis.window = { dispatchEvent() {} };
  try {
    laptop.onFileComplete(earlyCompleteId, new Blob(['x'], { type: 'application/octet-stream' }));
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  laptop.onMessage(JSON.stringify({ id: 'early-complete-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: earlyCompleteId, type: 'file', name: 'complete.bin', size: 1, mimeType: 'application/octet-stream', status: 'sending', progress: 0,
  } }));
  assert.equal(session.messages[0].attachment.status, 'complete', 'completion that overtakes its metadata must still complete the late bubble');
  assert.equal(session.messages[0].attachment.progress, 1, 'an overtaken completion keeps full progress when metadata arrives');
  assert.equal(typeof session.messages[0].attachment.url, 'string', 'an overtaken completion keeps its usable file URL when metadata arrives');
}
{
  session.messages = [];
  engine(true);
  const declineRaceId = crypto.randomUUID();
  laptop.onMessage(JSON.stringify({ id: 'decline-race-message', sender: 'me', text: '', timestamp: 1, attachment: {
    id: declineRaceId, type: 'file', name: 'race.bin', size: 1, mimeType: 'application/octet-stream', status: 'sending', progress: 0,
  } }));
  laptop.onFileOffer({ transferId: declineRaceId, name: 'race.bin', size: 1, mimeType: 'application/octet-stream' }, () => {});
  laptop.onFileOfferEnd(declineRaceId, false, 'declined');
  assert.equal(session.messages[0].attachment.note, 'offer-declined');
  laptop.onCancel(declineRaceId, 'cancelled');
  assert.equal(session.messages[0].attachment.note, 'offer-declined', 'a simultaneous generic cancel must not erase the receiver’s active decline');
}
console.log('PASS out-of-order consent control preserves waiting and terminal truth when metadata arrives');

const file = new File(['only for tablet'], 'private.txt', { type: 'text/plain' });
const attachment = { id: crypto.randomUUID(), type: 'file', name: file.name, size: file.size, mimeType: file.type };
{
  session.messages = [];
  const boundaryEngine = engine(true);
  const consentBoundaryAttachment = { ...attachment, id: crypto.randomUUID() };
  const originalSend = laptop.send;
  let unblockMetadata;
  let metadataSends = 0;
  laptop.send = async function(frame) {
    this.frames.push(JSON.parse(frame));
    metadataSends++;
    if (metadataSends === 1) await new Promise(resolve => { unblockMetadata = resolve; });
  };
  const bytesBeforeBoundary = laptop.bytes.length;
  const consentBoundarySend = boundaryEngine.sendMessage('', consentBoundaryAttachment, file);
  await new Promise(setImmediate);
  assert.equal(session.messages[0].attachment.status, 'preparing', 'a file must not claim sending before its consent/queue boundary is known');
  engine(true).cancelTransfer(session.messages[0].id);
  assert.equal(session.messages[0].attachment.status, 'cancelled', 'cancel must work while the file is still preparing');
  unblockMetadata();
  laptop.send = originalSend;
  const boundarySettled = await Promise.race([
    consentBoundarySend.then(() => 'settled', error => `threw ${error?.constructor?.name}`),
    new Promise(resolve => setTimeout(() => resolve('timeout'), 100)),
  ]);
  assert.equal(boundarySettled, 'settled', JSON.stringify({ status: session.messages[0].attachment.status, frames: laptop.frames.length, bytes: laptop.bytes.length }));
  assert.equal(laptop.bytes.length, bytesBeforeBoundary, 'cancelling while preparing must prevent byte sends');
}
console.log('PASS sender state stays honest before consent or byte movement');
let current = engine();
// A cached rolling estimate is not evidence that bytes are still moving.
const realNow = Date.now;
let clock = realNow();
try {
  Date.now = () => clock;
  tablet.onFileProgress('speed-freshness', 100, 10000);
  clock += 500;
  tablet.onFileProgress('speed-freshness', 200, 10000);
  assert.ok(current.transferSpeedFor('speed-freshness')?.bytesPerSec > 0);
  clock += 2500;
  tablet.onFileProgress('speed-freshness', 201, 10000);
  clock += 1000;
  assert.ok(current.transferSpeedFor('speed-freshness')?.bytesPerSec > 0, 'real bytes keep the reading live even below the React progress throttle');
  clock += 4000;
  assert.equal(current.transferSpeedFor('speed-freshness'), null, 'a stopped transfer must not keep claiming its cached live speed or ETA');
  tablet.onFileProgress('speed-freshness', 202, 10000);
  assert.equal(current.transferSpeedFor('speed-freshness')?.bytesPerSec, 0, 'resuming after an idle gap must not revive the old rate or ETA');
  clock += 500;
  tablet.onFileProgress('speed-freshness', 302, 10000);
  assert.ok(current.transferSpeedFor('speed-freshness')?.bytesPerSec > 0, 'a fresh moving window restores live telemetry');
} finally { Date.now = realNow; }
let queued = 0;
const initialSend = current.sendMessage('private', attachment, file, 0, () => { queued++; });
assert.equal(queued, 1, 'the composer must get synchronous acceptance when its local message exists, not wait for the file transfer');
await initialSend;
const message = session.messages.at(-1);
const initialMetadataFrame = tablet.frames.find(frame => frame.attachment?.id === message.attachment.transferIds?.tablet);
assert.equal(initialMetadataFrame?.attachment?.status, 'waiting', 'file metadata must not claim receiving before consent or byte movement');
current = engine();
current.reactToMessage(message.id, 'x');
assert.equal(laptop.reactions.length, 0, 'a targeted message ID must not be revealed in an unrelated peer reaction');
laptop.onMessage(JSON.stringify({ kind: 'resend_request', id: message.id }));
await new Promise(setImmediate);
assert.equal(laptop.bytes.length, 0, 'an unaddressed room member must not retrieve retained private bytes');
tablet.onMessage(JSON.stringify({ kind: 'resend_request', id: message.id }));
await new Promise(setImmediate);
assert.equal(tablet.bytes.length, 2, 'the original recipient can still recover the bytes');
assert.equal(tablet.frames.at(-1)?.attachment?.status, 'waiting', 'resend-serve metadata must not claim movement before consent or bytes');

const ordinaryResumeTransfer = tablet.resumeTransfer;
let releaseResendServe, resendServeStarted;
const resendServeSeen = new Promise(resolve => { resendServeStarted = resolve; });
tablet.resumeTransfer = async function(frame, resendFile, resendWireId) {
  this.frames.push(JSON.parse(frame));
  resendServeStarted();
  await new Promise(resolve => { releaseResendServe = resolve; });
  this.bytes.push({ file: resendFile, id: resendWireId });
};
session.messages = [{ ...message, attachment: { ...message.attachment, status: 'complete', progress: 1,
  recipients: [{ recipientId: 'tablet', state: 'sent', progress: 1 }] } }];
current = engine();
tablet.onMessage(JSON.stringify({ kind: 'resend_request', id: message.id }));
await resendServeSeen;
assert.equal(session.messages[0].attachment.recipients[0].state, 'waiting', 'a resend serve must not claim sending before consent or bytes');
releaseResendServe();
await new Promise(setImmediate);
tablet.resumeTransfer = ordinaryResumeTransfer;
console.log('PASS recipient-restricted reactions and retained-file recovery');

const durableFile = globalThis.__sendables.get(attachment.id);
globalThis.__sendables.clear(); // A browser can evict its local source bytes.
session.messages = [{ ...message, attachment: { ...message.attachment,
  recipients: [{ recipientId: 'tablet', state: 'failed', retryable: true }], status: 'failed' } }];
tablet.frames = []; tablet.bytes = [];
current = engine(); // A refreshed page has no in-memory File references.
await current.retryRecipient(message.id, 'tablet');
assert.equal(tablet.frames.length, 0, 'a missing file source must never produce a metadata-only successful retry');
assert.equal(session.messages[0].attachment.recipients[0].state, 'failed');
assert.equal(session.messages[0].attachment.recipients[0].retryable, false);
assert.equal(durableFile, file, 'focused uploads must persist their one shared source before starting');
console.log('PASS missing-source retry remains failed without sending metadata');

session.messages = [{ ...message, recipientParticipantIds: ['laptop'], attachment: {
  ...message.attachment, recipients: undefined, transferIds: undefined, status: 'failed',
} }];
const classicMissingFrames = laptop.frames.length;
current = engine(true);
await current.retryTransfer(message.id);
assert.equal(session.messages[0].attachment.note, 'source-unavailable', 'a missing local source must explain reselection, not blame the receiver or suggest a blind Retry');
assert.equal(session.messages[0].attachment.status, 'failed');
assert.equal(laptop.frames.length, classicMissingFrames, 'a missing classic source must send no retry metadata');
console.log('PASS classic missing-source retry preserves actionable local-source failure');

globalThis.__sendables.set(attachment.id, durableFile);
const originalWireId = message.attachment.transferIds.tablet;
session.messages = [];
current = engine(); // Link handlers predate the asynchronous history restore.
session.messages = [{ ...message, attachment: { ...message.attachment, status: 'interrupted',
  recipients: [{ recipientId: 'tablet', state: 'sending', progress: .3 }, { recipientId: 'laptop', state: 'sent', progress: 1 }] } }];
tablet.frames = []; tablet.bytes = []; laptop.bytes = [];
await current.handleChannelOpen(tablet);
await new Promise(setImmediate);
assert.equal(tablet.bytes.length, 1, 'refresh must resume the incomplete recipient from durable bytes');
assert.equal(tablet.bytes[0].id, originalWireId, 'resume must keep the recipient wire id and its receive floor');
assert.equal(tablet.bytes[0].file, file);
assert.equal(laptop.bytes.length, 0, 'a completed recipient must not be resent during another peer recovery');
assert.equal(session.messages[0].attachment.recipients[0].state, 'sent');
console.log('PASS focused upload refresh restores bytes and the same wire id, without resending successful legs');

session.messages = [{ ...message, attachment: { ...message.attachment, status: 'sending',
  recipients: [{ recipientId: 'tablet', state: 'sending', progress: .3 }] } }];
tablet.isSendLoopActive = () => true;
current = engine();
current.pauseTransfer(message.id);
assert.deepEqual(tablet.pauses, [originalWireId], 'focused pause must reach the addressed peer and wire transfer, not the classic peer');
assert.deepEqual(laptop.pauses, []);
assert.equal(session.messages[0].attachment.status, 'paused');
assert.equal(session.messages[0].attachment.recipients[0].state, 'paused');
current = engine(); current.resumeTransferById(message.id);
assert.deepEqual(tablet.resumes, [originalWireId]);
assert.equal(session.messages[0].attachment.recipients[0].state, 'sending');
console.log('PASS focused pause/resume controls the same per-device send loop');
session.messages = [{ ...session.messages[0], attachment: { ...session.messages[0].attachment, status: 'paused',
  recipients: [{ recipientId: 'tablet', state: 'paused', progress: .3 }] } }];
tablet.isSendLoopActive = () => false;
tablet.bytes = [];
current = engine(); current.resumeTransferById(message.id);
await new Promise(setImmediate);
assert.equal(tablet.bytes.length, 1, 'Resume after refresh restores the paused leg from durable bytes');
assert.equal(tablet.bytes[0].id, originalWireId);
console.log('PASS paused focused upload can resume after refresh');
let releaseSource;
globalThis.__readGate = new Promise(resolve => { releaseSource = resolve; });
session.messages = [{ ...session.messages[0], attachment: { ...session.messages[0].attachment, status: 'paused',
  recipients: [{ recipientId: 'tablet', state: 'paused', progress: .3 }] } }];
tablet.bytes = [];
current = engine(); current.resumeTransferById(message.id);
current.cancelRecipient(message.id, 'tablet');
releaseSource(); await new Promise(setImmediate);
assert.equal(tablet.bytes.length, 0);
assert.equal(session.messages[0].attachment.recipients[0].state, 'cancelled', 'Cancel during local source restoration must not return to Waiting');
console.log('PASS cancel wins over an asynchronous local source restore');
session.messages = [{ ...message, attachment: { ...message.attachment, status: 'paused',
  recipients: [{ recipientId: 'tablet', state: 'paused', progress: .3 }] } }];
const resumeNormally = tablet.resumeTransfer;
tablet.resumeTransfer = async () => { current.cancelRecipient(message.id, 'tablet'); };
current = engine();
await current.retryRecipient(message.id, 'tablet', true);
assert.equal(session.messages[0].attachment.recipients[0].state, 'cancelled', 'a late send completion must not overwrite the user cancellation');
tablet.resumeTransfer = resumeNormally;
console.log('PASS late send completion preserves user cancellation');
session.messages = [{ ...message, recipientParticipantIds: ['laptop'], attachment: { ...message.attachment,
  recipients: undefined, transferIds: undefined, status: 'interrupted' } }];
tablet.bytes = [];
current = engine(); await current.handleChannelOpen(tablet);
await new Promise(setImmediate);
assert.equal(tablet.bytes.length, 0, 'opening Tablet must not auto-resume a classic upload originally addressed to Laptop');
console.log('PASS automatic legacy recovery remains restricted to its original peer');

const pausedSource = new File([new Uint8Array(512 * 1024)], 'pause.bin', { type: 'application/octet-stream' });
for (const classic of [true, false]) {
  const target = classic ? laptop : tablet;
  const originalSend = target.sendFile;
  let rejectSend, beganSending;
  const started = new Promise(resolve => { beganSending = resolve; });
  target.sendFile = async (_file, wireId) => {
    target.onLocalQueueStart?.(wireId);
    target.onFileProgress?.(wireId, 1, 4);
    beganSending();
    await new Promise((_resolve, reject) => { rejectSend = reject; });
  };
  target.bytes = [];
  session.messages = [];
  current = engine(classic);
  const sending = current.sendMessage('', { ...attachment, name: pausedSource.name, size: pausedSource.size, mimeType: pausedSource.type, id: crypto.randomUUID() }, pausedSource);
  await started;
  const pausedId = session.messages[0].id;
  current = engine(classic);
  current.pauseTransfer(pausedId);
  assert.equal(session.messages[0].attachment.status, 'paused');
  rejectSend(new TransferInterruptedError()); // Peer replacement aborts its old loop.
  await sending;
  assert.equal(session.messages[0].attachment.status, 'paused', 'a reconnect interruption must preserve the user pause');
  await current.handleChannelOpen(target);
  await new Promise(setImmediate);
  assert.equal(target.bytes.length, 0, 'a reopened recipient must not auto-resume an intentionally paused upload');
  target.sendFile = originalSend;
  const pausedAttachment = session.messages[0].attachment;
  const wireId = classic ? pausedAttachment.id : pausedAttachment.transferIds[target.boundId];
  if (classic) primaryPeer = tablet; // Another room member can become the classic fallback.
  current = engine(classic); // Also prove a fresh engine can restore its durable source.
  current.resumeTransferById(pausedId);
  await new Promise(setImmediate);
  assert.equal(target.bytes.length, 1, 'explicit Resume must restart a missing classic/focused send loop');
  assert.equal(target.bytes[0].id, wireId, 'Resume preserves the receive offset on the original wire id');
  primaryPeer = laptop;
}
console.log('PASS classic and focused uploads stay paused on link replacement, then Resume restores the same wire id');

session.messages = [{ ...message, recipientParticipantIds: ['laptop'], attachment: { ...message.attachment,
  recipients: undefined, transferIds: undefined, status: 'paused' } }];
laptop.bytes = [];
primaryPeer = tablet;
const unrelatedCancels = tablet.cancels.length;
globalThis.__readGate = new Promise(resolve => { releaseSource = resolve; });
current = engine(true);
current.resumeTransferById(message.id);
current.cancelTransfer(message.id);
releaseSource();
await new Promise(setImmediate);
assert.equal(session.messages[0].attachment.status, 'cancelled', 'Cancel must work while a paused classic source is being restored');
assert.equal(laptop.bytes.length, 0, 'Cancel during classic source restoration must stop the resumed bytes');
assert.equal(laptop.cancels.at(-1), message.attachment.id, 'Cancel addresses the original classic peer and wire id');
assert.equal(tablet.cancels.length, unrelatedCancels, 'changing the fallback peer must not cancel an unrelated link');
current = engine(true);
await current.retryTransfer(message.id);
assert.equal(laptop.bytes.length, 1, 'explicit Retry must clear an old cancellation and resend the retained classic source');
assert.equal(session.messages[0].attachment.status, 'complete');
const classicRetryFrame = laptop.frames.at(-1);
assert.equal(classicRetryFrame?.attachment?.status, 'waiting', 'classic retry metadata must not claim movement before consent or bytes');
primaryPeer = laptop;
console.log('PASS Cancel wins during classic source restoration, and a later explicit Retry can send again');

let releaseSave;
globalThis.__writeGate = new Promise(resolve => { releaseSave = resolve; });
session.messages = [];
tablet.bytes = []; tablet.frames = [];
current = engine();
const preparing = current.sendMessage('', { ...attachment, id: crypto.randomUUID() }, file);
const preparingId = session.messages[0].id;
assert.equal(session.messages[0].attachment.status, 'preparing');
current.cancelRecipient(preparingId, 'tablet');
releaseSave();
await preparing;
assert.equal(session.messages[0].attachment.recipients[0].state, 'cancelled', 'finishing local persistence must not resurrect Cancelled as Waiting');
assert.equal(tablet.bytes.length, 0);
current = engine();
await current.handleChannelOpen(tablet);
await new Promise(setImmediate);
assert.equal(tablet.bytes.length, 0, 'a replacement link must not recover a cancelled Preparing upload');
console.log('PASS Cancel during initial file persistence survives reconnect without sending bytes');

session.messages = [{ ...message, attachment: { ...message.attachment, status: 'failed',
  recipients: [{ recipientId: 'tablet', state: 'failed', retryable: true }] } }];
current = engine();
await current.retryRecipient(message.id, 'tablet');
const focusedRetryFrame = tablet.frames.at(-1);
assert.equal(focusedRetryFrame?.attachment?.status, 'waiting', 'focused retry metadata must not claim movement before consent or bytes');

for (const frame of [classicRetryFrame, focusedRetryFrame]) {
  const original = { ...frame, attachment: { ...frame.attachment, attempt: 0 } };
  session.messages = [];
  current = engine();
  laptop.onMessage(JSON.stringify(original));
  laptop.onCancel(original.attachment.id);
  assert.equal(session.messages[0].attachment.status, 'cancelled');
  laptop.onMessage(JSON.stringify(frame));
  assert.equal(session.messages.length, 1, 'a retry updates its original receiver bubble');
  assert.equal(session.messages[0].attachment.status, 'waiting', 'new retry metadata must restore receiver controls without claiming byte movement');
  current = engine();
  current.cancelTransfer(frame.id);
  assert.equal(session.messages[0].attachment.status, 'cancelled', 'the receiver must be able to cancel the retried transfer');
  const registrations = laptop.expected.length;
  laptop.onMessage(JSON.stringify(original));
  assert.equal(laptop.expected.length, registrations, 'stale pre-retry metadata must not register an old receive again');
  assert.equal(session.messages[0].attachment.status, 'cancelled');
  laptop.onMessage(JSON.stringify({ ...frame, attachment: { ...frame.attachment, checksum: 'late-checksum' } }));
  assert.equal(session.messages[0].attachment.status, 'cancelled', 'a late checksum from the same attempt must not revive it');
}
console.log('PASS classic/focused Retry restores receiver cancellation without duplicate bubbles or stale-attempt revival');

// Local restoration is silent, but an actual peer resend of those bytes is
// a receive even when the sender reuses the saved transfer id and attempt.
const restoredMessage = { id: 'restored-receive', sender: 'partner', text: '', timestamp: 0,
  attachment: { ...attachment, status: 'restoring', progress: 0, attempt: 0 } };
session.messages = [restoredMessage];
current = engine(true);
assert.equal(session.messages[0].attachment.status, 'restoring');
const resendMetadata = { ...restoredMessage, attachment: { ...restoredMessage.attachment, status: 'sending' } };
laptop.onMessage(JSON.stringify(resendMetadata));
assert.equal(session.messages[0].attachment.status, 'waiting', 'same-id resend metadata must not claim byte movement before the first byte');
laptop.onFileProgress(attachment.id, 1, 4);
assert.equal(session.messages[0].attachment.status, 'receiving', 'the first byte after resend metadata proves live receipt');
assert.equal(session.messages[0].attachment.progress, .25);
session.messages = [{ ...session.messages[0], attachment: { ...session.messages[0].attachment, status: 'complete', progress: 1 } }];
laptop.onMessage(JSON.stringify(resendMetadata));
assert.equal(session.messages[0].attachment.status, 'complete', 'late same-attempt metadata must not reopen a completed receive');
console.log('PASS restored same-id resend becomes receiving without reopening completed history');

for (const classic of [true, false]) {
  primaryPeer = laptop;
  laptop.bytes = [];
  laptop.isSendLoopActive = () => false;
  globalThis.__sendables.set(attachment.id, durableFile);
  const recoveryId = `resend-interruption-${classic}`;
  session.messages = [{ ...message, id: recoveryId, recipientParticipantIds: ['laptop'], attachment: {
    ...attachment, status: 'complete', progress: 1,
    recipients: classic ? undefined : [{ recipientId: 'laptop', state: 'sent', progress: 1 }],
    transferIds: classic ? undefined : { laptop: attachment.id },
  } }];
  const resume = laptop.resumeTransfer;
  laptop.resumeTransfer = async () => { throw new TransferInterruptedError(); };
  current = engine(classic, ['laptop']);
  laptop.onMessage(JSON.stringify({ kind: 'resend_request', id: recoveryId }));
  await new Promise(setImmediate);
  const interrupted = session.messages[0].attachment;
  if (classic) assert.equal(interrupted.status, 'interrupted', 'an interrupted classic resend must stay automatically resumable');
  else assert.equal(interrupted.recipients[0].error, 'interrupted', 'an interrupted focused resend must keep its recoverable reason');
  laptop.resumeTransfer = resume;
  current = engine(classic, ['laptop']);
  await current.handleChannelOpen(laptop);
  await new Promise(setImmediate);
  assert.equal(laptop.bytes.length, 1, 'reopening the sender link must resume an interrupted resend');
  assert.equal(session.messages[0].attachment.status, 'complete');
}
console.log('PASS interrupted classic and focused resends resume on reconnect');

for (const classic of [true, false]) for (const resendFirst of [true, false]) {
  primaryPeer = laptop;
  laptop.bytes = [];
  globalThis.__sendables.set(attachment.id, durableFile);
  const recoveryId = `concurrent-resend-${classic}-${resendFirst}`;
  session.messages = [{ ...message, id: recoveryId, recipientParticipantIds: ['laptop'], attachment: {
    ...attachment, status: 'interrupted', progress: .25,
    recipients: classic ? undefined : [{ recipientId: 'laptop', state: 'failed', error: 'interrupted', progress: .25 }],
    transferIds: classic ? undefined : { laptop: attachment.id },
  } }];
  const resume = laptop.resumeTransfer;
  let finish;
  const inFlight = new Promise(resolve => { finish = resolve; });
  laptop.resumeTransfer = async (metadata, file, id) => { laptop.bytes.push({ id, file, resumed: true }); await inFlight; };
  current = engine(classic, ['laptop']);
  const request = () => laptop.onMessage(JSON.stringify({ kind: 'resend_request', id: recoveryId }));
  if (resendFirst) request();
  await current.handleChannelOpen(laptop);
  if (!resendFirst) request();
  request();
  await new Promise(setImmediate);
  assert.equal(laptop.bytes.length, 1, 'automatic recovery and resend requests must share one in-flight attempt per recipient');
  finish();
  await new Promise(setImmediate);
  assert.equal(session.messages[0].attachment.status, 'complete');
  laptop.resumeTransfer = resume;
}
console.log('PASS automatic recovery and duplicate resend requests share one attempt');

for (const classic of [true, false]) for (const failsAgain of [true, false]) {
  primaryPeer = laptop;
  globalThis.__sendables.set(attachment.id, durableFile);
  const recoveryId = `late-ack-timeout-${classic}-${failsAgain}`;
  session.messages = [{ ...message, id: recoveryId, recipientParticipantIds: ['laptop'], attachment: {
    ...attachment, status: 'complete', progress: 1,
    recipients: classic ? undefined : [{ recipientId: 'laptop', state: 'sent', progress: 1 }],
    transferIds: classic ? undefined : { laptop: attachment.id },
  } }];
  const resume = laptop.resumeTransfer;
  laptop.isReady = () => true;
  let attempts = 0;
  laptop.resumeTransfer = async () => { if (++attempts === 1 || failsAgain) throw new TransferInterruptedError(); };
  current = engine(classic, ['laptop']);
  laptop.onMessage(JSON.stringify({ kind: 'resend_request', id: recoveryId }));
  await new Promise(setImmediate);
  assert.equal(attempts, 2, 'a timeout after the relay has already recovered must renegotiate missing chunks once');
  assert.equal(session.messages[0].attachment.status, failsAgain ? classic ? 'interrupted' : 'failed' : 'complete');
  laptop.isReady = () => false;
  laptop.resumeTransfer = resume;
}
console.log('PASS late ACK timeout after relay recovery has one bounded resumed attempt');

session.messages = [];
const metadataPeer = peer('metadata-peer');
primaryPeer = metadataPeer;
const sendMetadata = metadataPeer.send;
metadataPeer.send = async () => { throw new TransferInterruptedError(); };
const metadataAttachment = { ...attachment, id: crypto.randomUUID() };
current = engine(true);
await current.sendMessage('', metadataAttachment, file);
assert.equal(session.messages[0].attachment.status, 'interrupted', 'a socket drop while flushing file metadata must preserve automatic recovery');
metadataPeer.send = sendMetadata;
current = engine(true); // Fresh in-memory refs: recovery must use the saved source.
await current.handleChannelOpen(metadataPeer);
await new Promise(setImmediate);
assert.equal(metadataPeer.bytes.length, 1, 'metadata interruption resumes its saved file when the peer reconnects');
assert.equal(metadataPeer.frames.at(-1)?.attachment?.status, 'waiting', 'automatic resume metadata must not claim movement before consent or bytes');
assert.equal(session.messages[0].attachment.status, 'complete');
console.log('PASS classic metadata interruption preserves the source and resumes on a replacement link');

session.messages = [];
const waitingMetadataPeer = peer('laptop');
primaryPeer = waitingMetadataPeer;
let releaseMetadata;
const metadataGate = new Promise(resolve => { releaseMetadata = resolve; });
waitingMetadataPeer.send = async () => metadataGate;
const waitingAttachment = { ...attachment, id: crypto.randomUUID() };
current = engine(true);
const waitingSend = current.sendMessage('', waitingAttachment, file);
await new Promise(setImmediate);
const waitingMessage = session.messages[0];
current = engine(true);
current.setPcm({ get: () => waitingMetadataPeer });
current.cancelTransfer(waitingMessage.id);
assert.equal(session.messages[0].attachment.status, 'cancelled');
releaseMetadata();
await waitingSend;
assert.equal(waitingMetadataPeer.bytes.length, 0, 'Cancel during a slow metadata flush must not start a new byte send afterwards');
assert.equal(session.messages[0].attachment.status, 'cancelled');
assert.equal(globalThis.__sendables.has(waitingAttachment.id), false, 'metadata-stage cancellation also drops the saved source');
console.log('PASS Cancel while metadata flushes prevents a new file loop and cleans up its source');

session.messages = [];
const locallyDeletedPeer = peer('laptop');
primaryPeer = locallyDeletedPeer;
let releaseDeletedMetadata;
const deletedMetadataGate = new Promise(resolve => { releaseDeletedMetadata = resolve; });
locallyDeletedPeer.send = async () => deletedMetadataGate;
current = engine(true);
const locallyDeletedSend = current.sendMessage('', { ...attachment, id: crypto.randomUUID() }, file);
await new Promise(setImmediate);
const locallyDeletedMessage = session.messages[0];
current = engine(true);
current.deleteLocalMessage(locallyDeletedMessage.id);
assert.equal(session.messages.length, 0);
releaseDeletedMetadata();
await locallyDeletedSend;
assert.equal(locallyDeletedPeer.bytes.length, 1,
  'deleting the local copy during metadata flush must not recall the remote file delivery');
assert.equal(session.messages.length, 0, 'finishing delivery must not recreate the locally deleted message');
console.log('PASS local-only deletion during metadata flush preserves remote file delivery');

// The real completed-item receipt side effect dispatches a browser event.
globalThis.window = new EventTarget();
session.messages = [];
current = engine();
await current.sendMessage('Seen only by Tablet');
const seenMessageId = session.messages[0].id;
laptop.onSeen?.(seenMessageId);
assert.equal(messageState(session.messages[0], 'tablet'), 'sending', 'an unaddressed peer cannot claim Seen — and without any receipt the copy honestly stays in-flight');
tablet.onSeen?.(seenMessageId);
assert.equal(messageState(session.messages[0], 'tablet'), 'seen',
  'a Seen receipt on a secondary device link must reach the focused thread status');
console.log('PASS secondary-link Seen is shown only for an addressed recipient');

session.messages = [];
current = engine(false, ['laptop', 'tablet']);
await current.sendMessage('Independent broadcast read receipts');
const broadcastSeenId = session.messages[0].id;
laptop.onSeen(broadcastSeenId);
assert.equal(messageState(session.messages[0], 'laptop'), 'seen');
assert.equal(messageState(session.messages[0], 'tablet'), 'sending', 'Laptop reading must not claim Tablet read it');
assert.equal(messageState(session.messages[0]), 'sending', 'All devices keeps the weakest receipt — no phantom sent without a peer acknowledgement');
tablet.onReceipt(broadcastSeenId);
assert.equal(messageState(session.messages[0]), 'delivered');
laptop.onReceipt(broadcastSeenId);
assert.equal(messageState(session.messages[0], 'laptop'), 'seen', 'a late Delivered must not regress Seen');
tablet.onSeen(broadcastSeenId);
assert.equal(messageState(session.messages[0]), 'seen');
console.log('PASS broadcast receipts remain independent in focused and All devices views');

session.messages = [];
primaryPeer = laptop;
current = engine(true);
await current.sendMessage('Classic receipt');
laptop.onSeen(session.messages[0].id);
assert.equal(messageState(session.messages[0]), 'seen', 'classic peer wiring retains Seen after sharing its handler');
console.log('PASS classic Seen uses the shared peer handler');

primaryPeer = null;
const beforeUnavailable = session.messages.length;
queued = 0;
await engine(true).sendMessage('Keep this in the composer', undefined, undefined, 0, () => { queued++; });
assert.equal(queued, 0, 'a missing destination never acknowledges a send or releases the draft');
assert.equal(session.messages.length, beforeUnavailable);

roomRoster.reset('studio');
roomRoster.applySnapshot({ seq: 1, participants: [
  { id: 'studio', name: 'Studio', platform: 'desktop', joinedAt: 1 },
  { id: 'tablet', name: 'Tablet', platform: 'tablet', joinedAt: 2 },
] });
roomRoster.setLink('tablet', 'connected');
current = engine(true); // The old classic peer left; Tablet's independent link remains.
queued = 0;
const survivingSend = current.sendMessage('Only the surviving Tablet', undefined, undefined, 0, () => { queued++; });
assert.equal(queued, 1, 'All devices must use the surviving room link after shrinking to two seats');
await survivingSend;
assert.deepEqual(session.messages.at(-1).recipientParticipantIds, ['tablet']);
assert(tablet.frames.some(frame => frame.text === 'Only the surviving Tablet'));
assert(!laptop.frames.some(frame => frame.text === 'Only the surviving Tablet'));
console.log('PASS local queue acknowledgement, unavailable-destination retention and surviving-link broadcast');

// sendFile waits for consent BEFORE taking its own page-wide byte budget.
// The engine must not add an earlier bulk budget around that consent wait.
session.messages = [];
let answerWaitingRecipients;
const unanswered = new Promise(resolve => { answerWaitingRecipients = resolve; });
const audience = ['first', 'second', 'third', 'fourth'].map(id => peer(id));
for (const recipient of audience.slice(0, 3)) {
  const send = recipient.sendFile.bind(recipient);
  recipient.sendFile = async (...args) => { await unanswered; await send(...args); };
}
const independent = useMessageEngine({
  getRoomId: () => 'private-test', getMessages: () => session.messages,
  getRenderMessages: () => session.messages, getPeer: () => audience[0],
  getRecipients: () => audience.map(recipient => recipient.boundId), ensureLink: async () => true,
  setSession: update => { session = update(session); }, sendSeenWhenVisible() {},
});
independent.setPcm({ get: id => audience.find(recipient => recipient.boundId === id) });
const fanout = independent.sendMessage('', { ...attachment, id: crypto.randomUUID() }, file);
for (let i = 0; i < 100 && audience[3].bytes.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5));
assert.equal(audience[3].bytes.length, 1, 'a fourth recipient can finish while three others have not answered their file offers');
assert(audience.slice(0, 3).every(recipient => recipient.bytes.length === 0));
assert(audience.every(recipient => recipient.frames[0]?.attachment?.status === 'waiting'), 'fan-out metadata must not claim receiving before consent or byte movement');
answerWaitingRecipients();
await fanout;
console.log('PASS unanswered file offers do not reserve bulk lanes ahead of other recipients');
