import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';
const { roomMessageGroups } = await tsImport('../src/lib/roomMessageGroups.ts', import.meta.url);
const photo = (id, sender = 'partner', timestamp = 1000) => ({ id, sender, timestamp, text: '', attachment: { id, name: id, type: 'image', size: 1, status: 'complete', url: 'blob:test' } });
const a = photo('a'), b = photo('b');
assert.equal(roomMessageGroups([], false).length, 0);
assert.deepEqual(roomMessageGroups([a, b], false).map(group => group.map(item => item.msg.id)), [['a', 'b']]);
assert.equal(roomMessageGroups([a, photo('mine', 'me')], false).length, 2);
assert.equal(roomMessageGroups([a, photo('just-inside', 'partner', 60_999)], false).length, 1, '59.999 seconds remains inside one file run');
assert.equal(roomMessageGroups([a, photo('boundary', 'partner', 61_000)], false).length, 2, 'exactly 60 seconds is outside the file-group boundary');
assert.equal(roomMessageGroups([a, photo('later', 'partner', 61_001)], false).length, 2);
assert.equal(roomMessageGroups([a, b], true).length, 2, 'different remote senders must never be collapsed in multi-device rooms');
assert.equal(roomMessageGroups([a, { ...b, attachment: { ...b.attachment, recipients: {} } }], false).length, 2);
assert.equal(roomMessageGroups([a, { id: 'text', sender: 'partner', timestamp: 1000, text: 'Hi' }, b], false).length, 3);
assert.deepEqual(roomMessageGroups([a, b], false)[0].map(item => item.idx), [0, 1], 'timeline metadata keeps original message positions');
const midnight = new Date(2026, 10, 22, 23, 59, 50).getTime();
assert.equal(roomMessageGroups([photo('late', 'partner', midnight), photo('next-day', 'partner', midnight + 20_000)], false).length, 2, 'a local day boundary must stay outside a file group');
console.log('PASS file grouping: sender, time, day and text boundaries, multi-device safety, original positions');

const { messageTextParts } = await tsImport('../src/lib/messageTextParts.ts', import.meta.url);
const mixed = messageTextParts('First note\r\nwith context\r\n\r\nhttps://example.org/one\r\nAnother note\r\nwww.example.org/two');
assert.deepEqual(mixed.map(part => part.text), ['First note\r\nwith context', 'https://example.org/one', 'Another note', 'www.example.org/two'], 'notes and standalone links have separate actions without rewriting their contents');
assert.deepEqual(mixed.map(part => part.url), [null, 'https://example.org/one', null, 'https://www.example.org/two']);
assert.equal(messageTextParts('One ordinary\nmultiline note').length, 1);
assert.deepEqual(messageTextParts('One paragraph\n\nSecond paragraph').map(part => part.text), ['One paragraph', 'Second paragraph']);
for (const literal of ['```js\nhttps://example.org\n\nconst value = 1;\n```', '  first column\n  second column\n\nhttps://example.org', '> quoted\n> https://example.org']) {
  assert.deepEqual(messageTextParts(literal).map(part => part.text), [literal], 'code, aligned data and quoted context stay together');
}
assert.equal(messageTextParts('javascript:alert(1)\nhttps://example.org').find(part => part.text.startsWith('javascript:'))?.url, null, 'only the existing safe link policy creates an opening action');
assert.deepEqual(messageTextParts('  note 👩🏽‍💻  \n\nhttps://example.org').map(part => part.text), ['  note 👩🏽‍💻  ', 'https://example.org'], 'copy keeps intentional spaces and complete Unicode');
assert.equal(messageTextParts(Array.from({ length: 1000 }, (_, i) => `https://example.org/${i}`).join('\n')).length, 1, 'huge pastes retain the existing full-message surface instead of thousands of controls');
console.log('PASS text grouping: independent notes/links, CRLF, literal content and bounded controls');
