/**
 * Synthetic regression test for defensive log redaction across client,
 * Node server, Cloudflare Worker, and Quick Share bridge loggers.
 *
 * Logs synthetic secrets (bearer tokens, JWTs, passwords, API keys, cookies,
 * emails, URL credentials/queries/fragments, full request bodies, and errors
 * containing secrets) through each logger and fails if any synthetic secret
 * appears in console output or diagnostic ring buffers, while verifying that
 * non-sensitive debug context stays readable.
 */

import assert from 'node:assert/strict';
import { diag, diagSnapshot, roomCreateDiagStart, roomCreateDiagEnd, getRoomDiags } from '../src/lib/diag';
import {
  REDACTED,
  logDebug,
  logError,
  logInfo,
  logWarn,
  redactLogArgs,
  redactText,
  redactUrl,
  redactValue,
} from '../src/lib/logRedaction';
import {
  REDACTED as WORKER_REDACTED,
  redactLogArgs as workerRedactLogArgs,
  redactText as workerRedactText,
  redactValue as workerRedactValue,
  workerError,
  workerLog,
} from '../worker/src/logRedaction';
import {
  redactEventValue as bridgeRedactEventValue,
  redactText as bridgeRedactText,
} from '../bridge/src/redact.js';

const FAKE_SECRETS = [
  'st_fake_bearer_token_9x8y7z6w5v4u',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmYWtlLXVzZXIifQ.fakeSigPayload1234567890',
  'SyntheticPass!2026#Secret',
  'sk-synthetic-api-key-0123456789abcdef',
  'ghp_syntheticFakeToken1234567890abcdef',
  'synthetic_cookie_val_998877',
  'fake_csrf_val_112233',
  'synthetic.person+test@example-redaction.invalid',
  'fakepass9988',
  'fake_query_tok_4455',
  'fakeFragmentKey9988776655',
  'fake_hdr_tok_887766',
  'fake_hdr_cookie_554433',
  'fake_body_secret_7766',
  'body.user@example-redaction.invalid',
  'sensitive-full-request-body-content',
  'fake_room_secret_443322',
  'fake_manage_key_112233',
  'fake_invite_code_9988',
  'fake_pin_7492',
] as const;

const captured: string[] = [];

function serializeArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === 'string') return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

function captureConsole(fn: () => void): string[] {
  const lines: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origInfo = console.info;
  const origDebug = console.debug;
  const origError = console.error;
  const record = (...args: unknown[]) => {
    const line = serializeArgs(args);
    lines.push(line);
    captured.push(line);
  };
  console.log = record;
  console.warn = record;
  console.info = record;
  console.debug = record;
  console.error = record;
  try {
    fn();
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.info = origInfo;
    console.debug = origDebug;
    console.error = origError;
  }
  return lines;
}

function assertNoSecrets(label: string, output: string) {
  for (const secret of FAKE_SECRETS) {
    assert.equal(
      output.includes(secret),
      false,
      `${label} leaked synthetic secret (${secret.slice(0, 12)}…)`,
    );
  }
}

const syntheticSecretText = [
  `Authorization: Bearer ${FAKE_SECRETS[0]}`,
  `jwt=${FAKE_SECRETS[1]}`,
  `password=${FAKE_SECRETS[2]}`,
  `api_key=${FAKE_SECRETS[3]}`,
  `gh=${FAKE_SECRETS[4]}`,
  `Cookie: session_id=${FAKE_SECRETS[5]}; csrf=${FAKE_SECRETS[6]}`,
  `email=${FAKE_SECRETS[7]}`,
  `https://fakeuser:${FAKE_SECRETS[8]}@signaling.example.invalid/space/abc?token=${FAKE_SECRETS[9]}#${FAKE_SECRETS[10]}`,
].join(' | ');

const syntheticRequest = {
  method: 'POST',
  url: `https://signaling.example.invalid/space/s1?token=${FAKE_SECRETS[9]}`,
  headers: {
    authorization: `Bearer ${FAKE_SECRETS[11]}`,
    cookie: `sid=${FAKE_SECRETS[12]}`,
  },
  body: {
    secret: FAKE_SECRETS[13],
    email: FAKE_SECRETS[14],
    payload: FAKE_SECRETS[15],
  },
};

const syntheticObject = {
  stage: 'transfer.retry',
  transferId: 'a1b2c3d4',
  status: 502,
  roomSecret: FAKE_SECRETS[16],
  manageKey: FAKE_SECRETS[17],
  inviteCode: FAKE_SECRETS[18],
  pinCode: FAKE_SECRETS[19],
  password: FAKE_SECRETS[2],
  apiKey: FAKE_SECRETS[3],
  cookie: `sid=${FAKE_SECRETS[5]}`,
  email: FAKE_SECRETS[7],
  requestBody: FAKE_SECRETS[15],
  nested: {
    token: FAKE_SECRETS[0],
    body: { raw: FAKE_SECRETS[15] },
  },
};

const syntheticError = new TypeError(
  `Upload failed for ${FAKE_SECRETS[7]} with Bearer ${FAKE_SECRETS[0]} and password=${FAKE_SECRETS[2]}`,
);

// 1. Client diag + ring buffer + roomCreateDiag
const diagLines = captureConsole(() => {
  diag('synthetic.secret_check', false, syntheticSecretText);
  diag('transfer.sent', true, '64/128 (chunk=65536b) id=a1b2c3d4');
  roomCreateDiagStart('req-1234', 'cloudflare');
  roomCreateDiagEnd('req-1234', 'failure', 'ROOM_CREATE_REJECTED', syntheticSecretText);
});

const diagOutput = diagLines.join('\n');
assertNoSecrets('client diag console', diagOutput);
assert.ok(diagOutput.includes(REDACTED), 'client diag console should include [REDACTED]');
assert.ok(diagOutput.includes('transfer.sent'), 'client diag should keep stage name');
assert.ok(diagOutput.includes('64/128'), 'client diag should keep chunk progress');
assert.ok(diagOutput.includes('a1b2c3d4'), 'client diag should keep truncated id');

const snapshotJson = JSON.stringify(diagSnapshot());
assertNoSecrets('client diagSnapshot()', snapshotJson);
const roomDiagsJson = JSON.stringify(getRoomDiags());
assertNoSecrets('client getRoomDiags()', roomDiagsJson);

// 2. Client/server logger helpers
const clientLines = captureConsole(() => {
  logError('[ShareTexts] error test', syntheticError, syntheticObject, syntheticRequest);
  logWarn('[ShareTexts] warn test', redactUrl(`https://fakeuser:${FAKE_SECRETS[8]}@signaling.example.invalid/ws?token=${FAKE_SECRETS[9]}#${FAKE_SECRETS[10]}`));
  logInfo('[ShareTexts] info test', redactText(syntheticSecretText));
  logDebug('[ShareTexts] debug test', redactValue(syntheticObject), ...redactLogArgs([syntheticRequest]));
});

const clientOutput = clientLines.join('\n');
assertNoSecrets('client/server loggers', clientOutput);
assert.ok(clientOutput.includes('TypeError:'), 'error type should remain readable');
assert.ok(clientOutput.includes('a1b2c3d4'), 'safe transferId should remain readable');
assert.ok(clientOutput.includes('502'), 'safe status code should remain readable');
assert.ok(clientOutput.includes('signaling.example.invalid/ws'), 'safe URL host/path should remain readable');

// 3. Worker logger helpers
const workerLines = captureConsole(() => {
  workerLog('[ShareText-space]', 'request failed', '/item/a1b2c3d4', syntheticError, syntheticObject, syntheticRequest);
  workerError('[circle] failed', workerRedactText(syntheticSecretText), workerRedactValue(syntheticObject), ...workerRedactLogArgs([syntheticRequest]));
});

const workerOutput = workerLines.join('\n');
assertNoSecrets('worker loggers', workerOutput);
assert.ok(workerOutput.includes(WORKER_REDACTED), 'worker logger should include [REDACTED]');
assert.ok(workerOutput.includes('/item/a1b2c3d4'), 'worker logger should keep safe route id');
assert.ok(workerOutput.includes('502'), 'worker logger should keep safe numeric status');

// 4. Bridge CLI redaction helper (control-mode helper log)
const bridgeSharedText = 'synthetic-user-shared-note-must-not-persist-in-helper-log';
const bridgeRedactedEvent = bridgeRedactEventValue({
  type: 'transfer-complete',
  sessionId: 'sess-a1b2c3d4',
  pinCode: FAKE_SECRETS[19],
  token: FAKE_SECRETS[0],
  email: FAKE_SECRETS[7],
  body: FAKE_SECRETS[15],
  text: bridgeSharedText,
  texts: [{ payloadId: '42', textType: 'text', text: bridgeSharedText, bytesReceived: 57 }],
  message: `Bearer ${FAKE_SECRETS[0]} password=${FAKE_SECRETS[2]}`,
});
const bridgeOutput = JSON.stringify(bridgeRedactedEvent) + '\n' + bridgeRedactText(syntheticSecretText);
assertNoSecrets('bridge redactor', bridgeOutput);
assert.equal(bridgeOutput.includes(bridgeSharedText), false, 'bridge control-mode redactor must not persist shared text');
assert.ok(bridgeOutput.includes(REDACTED), 'bridge redactor should include [REDACTED]');
assert.ok(bridgeOutput.includes('sess-a1b2c3d4'), 'bridge redactor should preserve sessionId');
assert.ok(bridgeOutput.includes('"payloadId":"42"'), 'bridge redactor should preserve payloadId');

// 5. Clean debug URL preservation
assert.equal(
  redactUrl('https://sharetext-signaling.alighttt.workers.dev'),
  'https://sharetext-signaling.alighttt.workers.dev/',
  'clean signaling URL origin should remain intact',
);
assert.equal(
  redactText('room created a1b2c3d4 WAITING members=2'),
  'room created a1b2c3d4 WAITING members=2',
  'clean diagnostic message should remain unchanged',
);

console.log(`PASS  log-redaction regression (${FAKE_SECRETS.length} synthetic secrets blocked across ${captured.length} captured log lines + diag buffers)`);
