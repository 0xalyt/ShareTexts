import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/lib/i18n';
import { RoomItemHeader } from '../src/components/RoomItemHeader';
import { dateKeyOf, roomMessageGroups } from '../src/lib/roomMessageGroups';
import type { ChatMessage } from '../src/types';

const item: ChatMessage = { id: 'one', sender: 'partner', timestamp: 0, text: 'Hello' };
const renderHeader = (timestamp: unknown) => renderToStaticMarkup(createElement(I18nProvider, {
  children: createElement(RoomItemHeader, { message: { ...item, timestamp: timestamp as number }, sender: 'Phone', selecting: false, selected: false, onActions: () => {} }),
}));
assert.match(renderHeader(0), /1970-01-01T00:00:00.000Z/, 'Valid epoch timestamps keep their semantic date');
for (const timestamp of [NaN, Infinity, -Infinity, 1e100, -1e100, 'bad', null, undefined, { toString: null, valueOf: null }]) {
  const markup = renderHeader(timestamp);
  assert.doesNotMatch(markup, /datetime=/i, 'Malformed peer times have no invented semantic date');
  assert.equal(dateKeyOf(timestamp as number), '', 'Malformed peer times cannot crash day grouping');
}
const badFile = { ...item, timestamp: { toString: null, valueOf: null } as unknown as number,
  attachment: { id: 'file', name: 'file.txt', size: 1, type: 'file' as const, mimeType: 'text/plain', status: 'complete' as const } };
assert.equal(roomMessageGroups([badFile, { ...badFile, id: 'two' }], false).length, 2, 'Invalid times never enter timestamp arithmetic for grouping');
console.log('PASS room surface: untrusted timestamps render and group safely');
