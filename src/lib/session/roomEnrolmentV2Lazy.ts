/* Lazy facade over the v2 enrolment graph (enrolment orchestrator +
 * membership crypto + credential vault). The graph is needed when a room is
 * created, joined, resumed or torn down — never at first paint — so its
 * weight belongs outside the entry chunk, exactly like transferStore.
 * Types track the implementation exactly via typeof; there is no second
 * copy of the signatures to drift. fragmentLinkSecret is deliberately NOT
 * here: it is synchronous at its use site and dependency-free — see
 * urlFragment.ts. */
import type * as E from './roomEnrolmentV2';
import type * as V from './credentialVault';

const loadE = () => import('./roomEnrolmentV2');
const loadV = () => import('./credentialVault');

export const prepareV2Create: typeof E.prepareV2Create = (...args) => loadE().then(m => m.prepareV2Create(...args));
export const prepareV2Join: typeof E.prepareV2Join = (...args) => loadE().then(m => m.prepareV2Join(...args));
export const routeCreateAck: typeof E.routeCreateAck = (...args) => loadE().then(m => m.routeCreateAck(...args));
export const routeJoinAck: typeof E.routeJoinAck = (...args) => loadE().then(m => m.routeJoinAck(...args));
export const settleEnrolmentAck: typeof E.settleEnrolmentAck = (...args) => loadE().then(m => m.settleEnrolmentAck(...args));
export const buildResumePayload: typeof E.buildResumePayload = (...args) => loadE().then(m => m.buildResumePayload(...args));
export const mintV2Proof: typeof E.mintV2Proof = (...args) => loadE().then(m => m.mintV2Proof(...args));
export const hasV2Credentials: typeof E.hasV2Credentials = (...args) => loadE().then(m => m.hasV2Credentials(...args));
export const dropV2Enrolment: typeof E.dropV2Enrolment = (...args) => loadE().then(m => m.dropV2Enrolment(...args));
export const executeLinkRotation: typeof E.executeLinkRotation = (...args) => loadE().then(m => m.executeLinkRotation(...args));
export const loadRoomCredentialsV2: typeof V.loadRoomCredentialsV2 = (...args) => loadV().then(m => m.loadRoomCredentialsV2(...args));

export type { V2CreatePreparation } from './roomEnrolmentV2';
