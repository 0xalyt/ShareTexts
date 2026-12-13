# Agent push: send into a room from a script

A script or AI agent can push text (or a small file) straight into a live
ShareTexts room — no account, no SDK, no second browser automation. This is
how "send this to my phone" works: one HTTPS POST, and the message lands as
an incoming bubble on every device seated in the room.

This document is the integration contract. The implementation is the truth:
`worker/src/index.ts` (the `push` route) and `worker/src/room.ts`
(`Room.handlePush`). The same API exists on the self-hosted Node server
(`server.ts`). If anything here ever disagrees with the code, believe the
code and fix this page.

## What it is — and what it is not

**It is:** a one-way door into a room you already control. You create the
room in the app, read its credentials, and POST content in.

**It is not:**

- **Not a platform.** There are no API keys, no accounts, no room creation
  over HTTP, no listing or search. Rooms are made in the app.
- **Not store-and-forward.** A push is fanned out over WebSocket to the
  devices seated in the room *at that moment*. Nothing is queued for later.
  If no device is seated, the content is gone — and the response still says
  `ok` (see below).
- **Not a way to read the room.** Push is write-only. There is no endpoint
  to retrieve messages or history.
- **Not end-to-end encrypted.** The service reads and forwards exactly the
  bytes you send. Normal room transfers are encrypted in transit; pushed
  content passes through the service in plaintext, then travels to devices
  over TLS. Do not push secrets you cannot entrust to the service.

## The one endpoint

```
POST {signaling-service}/api/push
```

The endpoint lives on the **signaling service**, not the website. In
production the website (`https://sharetexts.online`) rewrites `/api/*` to a
not-found page — a push sent there can never work. The production signaling
service is:

```
https://sharetext-signaling.alighttt.workers.dev
```

On a self-hosted setup, use that deployment's own base URL.

**Authentication:** the room secret as a bearer credential.

```
Authorization: Bearer <room secret>
```

The secret is a 26-character base32 string (`A–Z`, `2–7`), 128 bits random,
issued when the room is created.

## Get the credentials for a room you own

There is no separate agent token. The room secret **is** the credential, and
today the app does not display it in the interface. You read it from the
browser that created the room:

1. Open ShareTexts and choose **Send**. Wait for the pairing code to appear —
   the room now exists.
2. Open the browser's developer console on that tab and run:

   ```js
   JSON.parse(localStorage.getItem('sharetext.session.v1'))
   ```

   The object has `roomId` (a UUID) and `secret` (the bearer). Copy both.

This is your own credential in your own browser — reading it is fine. What
you do with it next is where the care matters.

## Trust model — read this before automating

**The bearer is the room key, not just a push key.** The same secret joins
the room as a full member (`join_with_link` validates it). Anyone holding it
can push into the room **and read everything in the room**. Treat it like a
password:

- **Never** put it in logs, analytics, screenshots, or public URLs.
- **Never** paste it into an agent prompt or a chat with a model you do not
  control. If an agent needs to push, hand the secret to the *script* through
  an environment variable — not to the model in plaintext conversation.
- Use it only with scripts you trust. Review any script before you give it
  the bearer.
- There is no rotation and no revocation. If the secret leaks, **close the
  room** — that invalidates it — and open a new one.
- Anyone with the secret can push until the room expires. Rooms idle-expire
  after 5 hours; every push counts as activity and resets that timer, so an
  automated pusher can keep a room alive indefinitely.

## Request formats

Three shapes, one endpoint. `roomId` is always the room UUID.

### 1. Text (JSON)

```
POST /api/push
Authorization: Bearer <secret>
Content-Type: application/json

{ "roomId": "<uuid>", "text": "The build is green." }
```

### 2. Small file (JSON, base64)

```
POST /api/push
Authorization: Bearer <secret>
Content-Type: application/json

{ "roomId": "<uuid>", "name": "notes.txt",
  "mimeType": "text/plain", "dataBase64": "aGVsbG8=" }
```

`mimeType` is optional (defaults to `application/octet-stream`), `name` is
required. Base64 inflates size by a third: an 8 MiB file is ~10.7 MiB of JSON.

### 3. Binary file (raw body)

```
POST /api/push?roomId=<uuid>
Authorization: Bearer <secret>
Content-Type: application/octet-stream
X-File-Name: notes.txt
X-File-Mime: text/plain

<raw bytes>
```

`X-File-Name` / `X-File-Mime` are optional (defaults: `file`,
`application/octet-stream`).

## Limits and semantics

| What | Truth |
| --- | --- |
| Text size | Capped at **256 KiB**. Longer text is **silently truncated**, not rejected. |
| File size | **1 byte – 8 MiB** of raw bytes. Empty or larger is rejected with `400`. |
| File name / MIME | Truncated to 200 / 100 characters. |
| Rate limit | **30 pushes per 60 s per IP** (`push` scope, `worker/src/registry.ts`). Over budget → `429`; wait, don't hammer. |
| Fan-out | Files travel to devices as ~45 KiB base64 chunks over the room WebSocket; the client reassembles them into a normal attachment bubble. |
| Delivery tag | Devices render the message as an incoming bubble tagged "From your push link" — it never looks like it was typed on the partner device. |
| Room lifetime | Push requires the room to exist. Rooms idle-expire after 5 h; a push resets the idle timer. |

### What `ok` means — exactly

```json
{ "ok": true, "messageId": "b1c1…" }
```

A `200` means **the room accepted and processed your push**. It does **not**
mean any device received, displayed, or downloaded the content. Delivery is
a fan-out to whichever devices are seated live in that instant:

- A device whose socket is in disconnect grace is skipped.
- If **no device is seated, the content is dropped and the response is still
  `200`**. There is no retry, no queue, no copy kept.
- The creator's own seated tab counts as a device — you can test the whole
  path with one browser and watch your own bubble arrive.

If delivery matters, keep a receiving device connected and treat the human
feedback (the bubble appearing) as the confirmation.

### Errors

| Status | Meaning |
| --- | --- |
| `400` | Malformed body, `roomId` missing/not a UUID, invalid base64, or file empty / over 8 MiB. |
| `401` | Missing or wrong bearer secret. Do not retry in a loop — fix the credential. |
| `404` | Room not found — it expired or was closed. Create a fresh room in the app. |
| `429` | Rate limited. Wait for the window to pass. |
| `503` | The service couldn't reach the room's Durable Object. Retry is reasonable. |

## Copy-paste examples

Setup for all of them — the values from your own browser console:

```bash
# bash
export SIGNALING_URL="https://sharetext-signaling.alighttt.workers.dev"
export ROOM_ID="paste-the-room-uuid"
export ROOM_SECRET="paste-the-26-char-secret"
```

```powershell
# PowerShell
$env:SIGNALING_URL = "https://sharetext-signaling.alighttt.workers.dev"
$env:ROOM_ID = "paste-the-room-uuid"
$env:ROOM_SECRET = "paste-the-26-char-secret"
```

Keep the secret out of the command itself wherever you can — environment
variables don't land in shell history the way a pasted `-H "Authorization:
Bearer …"` line does.

### Example 1 — send text (curl)

```bash
curl -sS -X POST "$SIGNALING_URL/api/push" \
  -H "Authorization: Bearer $ROOM_SECRET" \
  -H "Content-Type: application/json" \
  --data "{\"roomId\":\"$ROOM_ID\",\"text\":\"Hello from curl — check the receiving device.\"}"
```

Expected output (the id differs every time):

```json
{"ok":true,"messageId":"5f47ac10-…"}
```

The same request in PowerShell, if that is your shell:

```powershell
Invoke-RestMethod -Method Post -Uri "$env:SIGNALING_URL/api/push" `
  -Headers @{ Authorization = "Bearer $env:ROOM_SECRET" } `
  -ContentType "application/json" `
  -Body (@{ roomId = $env:ROOM_ID; text = "Hello from PowerShell" } | ConvertTo-Json)
```

### Example 2 — send a small file as JSON base64 (node)

Save as `push-file.mjs`, then `node push-file.mjs notes.txt`. Node 18+,
no dependencies.

```js
// push-file.mjs — push a small file into your ShareTexts room as base64 JSON.
// Reads ROOM_ID, ROOM_SECRET and SIGNALING_URL from the environment so the
// bearer never appears in the script, the command line, or shell history.
import { readFileSync } from 'node:fs';

const base = (process.env.SIGNALING_URL || 'https://sharetext-signaling.alighttt.workers.dev').replace(/\/+$/, '');
const roomId = process.env.ROOM_ID;
const secret = process.env.ROOM_SECRET;
if (!roomId || !secret) {
  console.error('Set ROOM_ID and ROOM_SECRET first (see docs/agent-push.md).');
  process.exit(1);
}

const path = process.argv[2] || 'notes.txt';
const bytes = readFileSync(path);
if (bytes.length === 0 || bytes.length > 8 * 1024 * 1024) {
  console.error('File must be between 1 byte and 8 MiB.');
  process.exit(1);
}
const name = path.split(/[\\/]/).pop();

const res = await fetch(`${base}/api/push`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${secret}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({
    roomId,
    name,
    mimeType: 'application/octet-stream',
    dataBase64: bytes.toString('base64'),
  }),
});
const body = await res.text();
console.log(res.status, body);
if (!res.ok) process.exit(1);
```

Expected output:

```
200 {"ok":true,"messageId":"…"}
```

The file arrives as a normal attachment bubble on every seated device,
reassembled byte-identical. Test it with a small text file first.

## Verify your setup end to end

`scripts/verify-agent-push.mjs` exercises the exact contract above against a
local Worker — real room creation over the wire protocol, text push, file
push, auth failures, and the empty-room drop semantics:

```
npm run worker:dev            # terminal 1 — local signaling on :8787
node scripts/verify-agent-push.mjs   # terminal 2
```

Against production, the honest end-to-end check is the manual one: create
the room, keep one tab seated, run Example 1, watch the bubble arrive tagged
"From your push link".
