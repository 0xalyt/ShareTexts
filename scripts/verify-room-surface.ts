import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/lib/i18n';
import { RoomItemHeader } from '../src/components/RoomItemHeader';
import { dateKeyOf, roomMessageGroups } from '../src/lib/roomMessageGroups';
import type { ChatMessage } from '../src/types';
import { hasRichMarkup, renderRichText } from '../src/lib/richText';
import { roomReplyQuote } from '../src/lib/roomSurface';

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
const replyText = `${roomReplyQuote(item)}\n\nhttps://example.org/shared-reference`;
const replyMarkup = renderToStaticMarkup(createElement('div', null, renderRichText(replyText)));
assert.match(replyMarkup, /href="https:\/\/example.org\/shared-reference"/, 'A URL-only reply remains openable');
assert.match(replyMarkup, /<blockquote\b[^>]*>Hello<\/blockquote>/, 'Reply context is a quoted item, not raw Markdown syntax');
assert.doesNotMatch(replyMarkup, /&gt; Hello/, 'Quote markers do not leak into the rendered item');
const nestedQuote = renderToStaticMarkup(createElement('div', null, renderRichText('> > https://example.org/original\n> last reply\n\nNew reply')));
assert.match(nestedQuote, /<blockquote\b[^>]*><a[^>]*href="https:\/\/example.org\/original"/, 'Nested reply context stays quoted and openable without recursive parsing');
assert.doesNotMatch(nestedQuote, /&gt;/, 'Nested protocol quote markers are presentation, not visible content');
assert.doesNotMatch(renderToStaticMarkup(createElement('div', null, renderRichText('> javascript:alert(1)\n> <img src=x onerror=alert(1)>'))), /href=|<img/, 'Quoted peer content stays escaped with the same URL allowlist');
assert.doesNotThrow(() => renderRichText('> a\n'.repeat(70_000)), 'A large quoted note does not exhaust the function-argument stack');
const longLinkQuote = roomReplyQuote({ ...item, text: `https://example.org/${'long-path/'.repeat(40)}` });
assert.ok(longLinkQuote.endsWith('…'), 'The long-link fixture is an excerpt, not a complete URL');
const longLinkMarkup = renderToStaticMarkup(createElement('div', null, renderRichText(longLinkQuote)));
assert.doesNotMatch(longLinkMarkup, /href=/, 'An excerpted quoted URL stays inert instead of inventing a different destination');
assert.match(longLinkMarkup, /…<\/blockquote>/, 'The unchanged plain-text excerpt remains readable');
const operatorMarkup = renderToStaticMarkup(createElement('div', null, renderRichText('>= 500\n>> 2\n>literal\n\n**Limit**')));
assert.match(operatorMarkup, /&gt;= 500\n&gt;&gt; 2\n&gt;literal/, 'Comparison, bit-shift and literal greater-than prefixes keep their operators');
assert.doesNotMatch(operatorMarkup, /<blockquote/, 'A greater-than character without a following space is not reply syntax');
assert.equal(hasRichMarkup('>= 500\n>> 2\n>literal'), false, 'Markup detection uses the same explicit quote prefix');
const quotedOperator = renderToStaticMarkup(createElement('div', null, renderRichText('> >= 500')));
assert.match(quotedOperator, /<blockquote\b[^>]*>&gt;= 500<\/blockquote>/, 'A real quote preserves an operator inside it');
assert.doesNotMatch(renderToStaticMarkup(createElement('div', null, renderRichText('> Hello\n\njavascript:alert(1)'))), /href=/, 'Reply links keep the HTTP(S) allowlist');
assert.match(renderToStaticMarkup(createElement('div', null, renderRichText('> Hello\n\nwww.example.org'))), /href="https:\/\/www.example.org/, 'www reply links use the existing HTTPS policy');
console.log('PASS room surface: safe untrusted dates and openable quoted replies');
