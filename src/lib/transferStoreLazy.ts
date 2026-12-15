/**
 * Lazy facade over transferStore.ts — identical async signatures, but the
 * IndexedDB implementation (~33 KB raw) leaves the entry chunk and loads as
 * its own chunk on first use. Every consumer path is already async and
 * dominated by network or IDB round-trips, so the one-time chunk fetch is
 * invisible beside the work it enables; what is removed is parse/compile
 * cost on the critical path to first paint.
 *
 * The wrappers use `typeof` assignment so parameter and return types track
 * the implementation exactly — there is no second copy of the signatures
 * to drift.
 *
 * Test harnesses that exercise the store itself import transferStore.ts
 * directly; production modules import this facade.
 */
import type * as TS from './transferStore';

export type { OpfsReceiveStateRecord } from './transferStore';

const load = () => import('./transferStore');

export const saveSendable: typeof TS.saveSendable = async (...args) => (await load()).saveSendable(...args);
export const getSendable: typeof TS.getSendable = async (...args) => (await load()).getSendable(...args);
export const deleteSendable: typeof TS.deleteSendable = async (...args) => (await load()).deleteSendable(...args);

export const saveTransferState: typeof TS.saveTransferState = async (...args) => (await load()).saveTransferState(...args);
export const deleteTransferState: typeof TS.deleteTransferState = async (...args) => (await load()).deleteTransferState(...args);

export const saveReceivedFile: typeof TS.saveReceivedFile = async (...args) => (await load()).saveReceivedFile(...args);
export const getReceivedFile: typeof TS.getReceivedFile = async (...args) => (await load()).getReceivedFile(...args);
export const deleteReceivedFile: typeof TS.deleteReceivedFile = async (...args) => (await load()).deleteReceivedFile(...args);
export const pruneReceivedFiles: typeof TS.pruneReceivedFiles = async (...args) => (await load()).pruneReceivedFiles(...args);

export const saveOpfsReceiveState: typeof TS.saveOpfsReceiveState = async (...args) => (await load()).saveOpfsReceiveState(...args);
export const getOpfsReceiveState: typeof TS.getOpfsReceiveState = async (...args) => (await load()).getOpfsReceiveState(...args);
export const deleteOpfsReceiveState: typeof TS.deleteOpfsReceiveState = async (...args) => (await load()).deleteOpfsReceiveState(...args);
export const sweepExpiredOpfsReceiveStates: typeof TS.sweepExpiredOpfsReceiveStates = async (...args) => (await load()).sweepExpiredOpfsReceiveStates(...args);

export const enqueueMessageOutbox: typeof TS.enqueueMessageOutbox = async (...args) => (await load()).enqueueMessageOutbox(...args);
export const listMessageOutbox: typeof TS.listMessageOutbox = async (...args) => (await load()).listMessageOutbox(...args);
export const writeMessageOutboxState: typeof TS.writeMessageOutboxState = async (...args) => (await load()).writeMessageOutboxState(...args);
export const deleteMessageOutbox: typeof TS.deleteMessageOutbox = async (...args) => (await load()).deleteMessageOutbox(...args);
export const sweepExpiredMessageOutbox: typeof TS.sweepExpiredMessageOutbox = async (...args) => (await load()).sweepExpiredMessageOutbox(...args);
export const deleteMessageOutboxRoom: typeof TS.deleteMessageOutboxRoom = async (...args) => (await load()).deleteMessageOutboxRoom(...args);
export const advanceMessageOutboxBase: typeof TS.advanceMessageOutboxBase = async (...args) => (await load()).advanceMessageOutboxBase(...args);

export const rememberMessageInbox: typeof TS.rememberMessageInbox = async (...args) => (await load()).rememberMessageInbox(...args);
export const getMessageInboxCursor: typeof TS.getMessageInboxCursor = async (...args) => (await load()).getMessageInboxCursor(...args);
export const advanceMessageInboxCursor: typeof TS.advanceMessageInboxCursor = async (...args) => (await load()).advanceMessageInboxCursor(...args);
export const sweepExpiredMessageInbox: typeof TS.sweepExpiredMessageInbox = async (...args) => (await load()).sweepExpiredMessageInbox(...args);
export const deleteMessageInboxRoom: typeof TS.deleteMessageInboxRoom = async (...args) => (await load()).deleteMessageInboxRoom(...args);
