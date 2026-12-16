// Two-page discriminator harness — the rapid-iteration fix laboratory.
// Usage: node twopage-probe.mjs <pattern>
// Patterns: park-half (app today), park-tight, continuous-small
import { chromium } from 'playwright';
const pattern = process.argv[2] || 'park-half';

const run = async (pattern) => {
  const browser = await chromium.launch();
  const ctx1 = await browser.newContext();
  const ctx2 = await browser.newContext();
  const sendPage = await ctx1.newPage();
  const recvPage = await ctx2.newPage();
  await sendPage.goto('http://127.0.0.1:3123/');
  await recvPage.goto('http://127.0.0.1:3123/');
  await recvPage.evaluate(() => {
    window.pc = new RTCPeerConnection();
    window.received = 0; window.firstAt = 0; window.shape = [];
    window.pc.onicecandidate = e => { if (e.candidate) window.cands = (window.cands || []).concat([e.candidate.toJSON()]); };
    window.pc.ondatachannel = e => {
      const ch = e.channel;
      ch.binaryType = 'arraybuffer';
      let lastMark = 0, lastBytes = 0;
      ch.onmessage = m => {
        if (!window.firstAt) { window.firstAt = performance.now(); lastMark = window.firstAt; }
        window.received += m.data.byteLength;
        const now = performance.now();
        if (now - lastMark >= 200) { window.shape.push(Math.round((window.received - lastBytes) / 1024)); lastBytes = window.received; lastMark = now; }
      };
    };
  });
  const offer = await sendPage.evaluate(async () => {
    window.pc = new RTCPeerConnection();
    window.candsOut = [];
    window.pc.onicecandidate = e => { if (e.candidate) window.candsOut.push(e.candidate.toJSON()); };
    window.dc = window.pc.createDataChannel('x', { ordered: true });
    const offer = await window.pc.createOffer();
    await window.pc.setLocalDescription(offer);
    return offer;
  });
  await recvPage.evaluate(async (offer) => {
    await window.pc.setRemoteDescription(offer);
    const answer = await window.pc.createAnswer();
    await window.pc.setLocalDescription(answer);
    window.answerOut = answer;
  }, offer);
  const answer = await recvPage.evaluate(() => window.answerOut);
  await sendPage.evaluate(async (answer) => { await window.pc.setRemoteDescription(answer); }, answer);
  for (let i = 0; i < 6; i++) {
    await new Promise(r => setTimeout(r, 400));
    const sc = await sendPage.evaluate(() => window.candsOut.splice(0));
    for (const c of sc) await recvPage.evaluate(c => window.pc.addIceCandidate(c), c);
    const rc = await recvPage.evaluate(() => (window.cands || []).splice(0));
    for (const c of rc) await sendPage.evaluate(c => window.pc.addIceCandidate(c), c);
  }
  await sendPage.evaluate((pattern) => {
    const SIZE = 131092;
    window.sent = 0;
    const numChunks = Math.ceil(48 * 1024 * 1024 / SIZE);
    const waitLow = (min) => new Promise(resolve => {
      if (window.dc.bufferedAmount <= min) { resolve(true); return; }
      const prev = window.dc.bufferedAmountLowThreshold;
      const onLow = () => { window.dc.removeEventListener('bufferedamountlow', onLow); window.dc.bufferedAmountLowThreshold = prev; resolve(true); };
      window.dc.bufferedAmountLowThreshold = Math.max(min - 64 * 1024, 64 * 1024);
      window.dc.addEventListener('bufferedamountlow', onLow);
    });
    window.t0 = performance.now();
    (async () => {
      if (pattern === 'paced') {
        // fixed-rate production: one chunk per 3ms — never burst the transport
        (async () => {
          while (window.sent < numChunks) {
            try { window.dc.send(new ArrayBuffer(SIZE)); } catch {}
            window.sent++;
            await new Promise(r => setTimeout(r, 3));
          }
        })();
      } else if (pattern === 'continuous-small') {
        // never deep-park: keep at most ~1MB in flight, top up continuously
        window.dc.bufferedAmountLowThreshold = 512 * 1024;
        const pump = async () => {
          while (window.sent < numChunks) {
            if (window.dc.bufferedAmount > 1024 * 1024) { await waitLow(512 * 1024); }
            else {
              try { window.dc.send(new ArrayBuffer(SIZE)); } catch {}
              window.sent++;
              await Promise.resolve();
            }
          }
        };
        pump();
      } else {
        const resumeAt = pattern === 'park-tight' ? 8 * 1024 * 1024 - 256 * 1024 : 4 * 1024 * 1024;
        (async () => {
          while (window.sent < numChunks) {
            if (window.dc.bufferedAmount > 8 * 1024 * 1024) await waitLow(resumeAt);
            try { window.dc.send(new ArrayBuffer(SIZE)); } catch {}
            window.sent++;
            await Promise.resolve();
          }
        })();
      }
    })();
  }, pattern);
  let done = false;
  for (let i = 0; i < 40 && !done; i++) {
    await new Promise(r => setTimeout(r, 500));
    const st = await recvPage.evaluate(() => window.received);
    if (st >= 48 * 1024 * 1024) done = true;
  }
  const final = await recvPage.evaluate(() => ({ received: window.received, shape: window.shape }));
  const tEnd = await sendPage.evaluate(() => performance.now());
  const t0 = await sendPage.evaluate(() => window.t0);
  console.log(`${pattern}: ${(final.received / ((tEnd - t0) / 1000) / 1024 / 1024).toFixed(1)} MB/s — shape: ${JSON.stringify(final.shape.slice(0, 14))}`);
  await browser.close();
};
await run(pattern);
