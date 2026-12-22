import assert from 'node:assert/strict';

export async function verifyLinkPreviewUi(sender, receiver, sendMessage, available = true) {
  const publicLink = 'https://example.org/preview-fixture#local-fragment';
  const requests = [];
  const routePattern = /\/api\/preview(?:\?|$)/;
  const handlePreview = async route => {
    const request = route.request();
    requests.push({ url: request.url(), method: request.method(), body: request.postData() });
    await route.fulfill({ json: { title: 'Fixture preview title' } });
  };
  for (const page of [sender, receiver]) await page.route(routePattern, handlePreview);

  try {
    const receiveLink = async url => {
      await sendMessage(sender, url);
      const anchor = receiver.locator(`a[href="${url}"]`);
      await anchor.waitFor({ state: 'attached' });
      await anchor.scrollIntoViewIfNeeded();
      return anchor.locator('..');
    };
    for (const url of [
      'https://www.sharetexts.online/s/preview-fixture',
      'https://sharetexts.online/space/preview-fixture#k=local-secret',
      'https://example.org/article?token=fixture-secret',
    ]) {
      const card = await receiveLink(url);
      assert.equal(await card.getByRole('button', { name: 'Load link preview' }).count(), 0, 'sensitive links remain plain');
    }
    const card = await receiveLink(publicLink);
    const load = card.getByRole('button', { name: 'Load link preview' });
    if (!available) {
      assert.equal(await load.count(), 0, 'a deliberately disabled endpoint has no preview control');
      assert.deepEqual(requests, [], 'a disabled endpoint must not receive preview requests');
      console.log('PASS link preview UI: disabled endpoint leaves links plain');
      return;
    }
    await load.waitFor();
    assert.deepEqual(requests, [], 'rendering a card must not request a preview');
    await load.click();
    await card.getByText('Fixture preview title', { exact: true }).waitFor();
    assert.deepEqual(requests, [{
      url: new URL('/api/preview', receiver.url()).href,
      method: 'POST',
      body: JSON.stringify({ url: 'https://example.org/preview-fixture' }),
    }]);
    assert.equal(await card.locator('a').getAttribute('href'), publicLink, 'opening the link still uses the original fragment');
    console.log('PASS link preview UI: opt-in only, no sensitive requests, fragment stripped from the POST');
  } finally {
    for (const page of [sender, receiver]) await page.unroute(routePattern, handlePreview);
  }
}
