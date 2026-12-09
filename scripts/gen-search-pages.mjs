#!/usr/bin/env node
/**
 * Answer-first search pages, generated as plain static HTML.
 *
 * The content is intentionally duplicated nowhere else: each page answers one
 * device-or-task intent, shows the same honest ShareTexts flow, and links the
 * cluster together. Every visible FAQ line is copied verbatim into FAQPage
 * JSON-LD. Run: node scripts/gen-search-pages.mjs
 */
import fs from 'node:fs';

const ORIGIN = 'https://sharetexts.online';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The answer-first pages use the same footer as the rest of the guide shell.
// Lifting it at generation time keeps the utility, docs, legal, and maker links
// in one place instead of maintaining a second footer copy here.
const shell = fs.readFileSync('public/guides/how-to-transfer-files-between-devices.html', 'utf8');
const shellFooter = shell.match(/<footer class="footer-rich">[\s\S]*?<\/footer>/)?.[0];
if (!shellFooter) throw new Error('guide shell footer not found');

const privacy = 'Live rooms are temporary and encrypted in transit. When a direct peer connection is not possible, encrypted traffic uses the relay. The service issues the room secret and could derive its key, so this is not a zero-knowledge promise. Save received files you want to keep.';

const notBestChoices = [
  ['Nearby Apple devices', 'Use built-in Apple sharing when both Apple devices support it and are nearby. It is already integrated and can be faster for large files.'],
  ['Supported nearby devices', 'Use Quick Share when both devices support it and are nearby. It is already integrated and can be faster for large local transfers.'],
  ['An offline local network', 'Use LocalSend when installing its app is acceptable and both devices are on the same local network. It does not need the internet connection ShareTexts uses.'],
  ['Much-later delivery to anyone', 'Use cloud storage when an arbitrary recipient needs a file much later, needs a lasting link, or must open it after a live room or Temporary Space has ended.'],
];

const flow = (sendDevice, receiveDevice) => [
  [`Open ShareTexts on both devices`, `Use the browser already on ${sendDevice} and ${receiveDevice}. Go to sharetexts.online on both. No account or email is needed.`],
  [`Start the room on the sending device`, `Choose Send. ShareTexts shows a QR code, a room link, and a six-digit code.`],
  [`Join from the receiving device`, `Choose Receive, then scan the QR code or type the six digits. The browser connects the two devices.`],
  [`Send and save`, `Choose text, a link, photos, videos, or files on ${sendDevice}. When they arrive on ${receiveDevice}, download or save the copies you want to keep.`],
];

const PAGES = [
  {
    slug: 'iphone-to-windows', path: '/iphone-to-windows',
    title: 'How to send files from iPhone to Windows in a browser',
    description: 'Send photos, videos, links, and files from an iPhone to a Windows PC with a browser, QR code, or six-digit code. No app, cable, account, or iTunes.',
    h1: 'How to send files from iPhone to Windows',
    lead: 'Open sharetexts.online in Safari on the iPhone and in a browser on the Windows PC. Choose Send on the iPhone, join with the QR code or six-digit code on the PC, then send the item. Download it on the PC when it arrives.',
    native: [
      ['Why the built-in tools do not solve it', `Apple device sharing is built for Apple destinations, so a Windows PC cannot appear as a destination. Quick Share for Windows is built for Android phones, not iPhones. iCloud can move a file through a web upload, but that adds a cloud copy and a second download step.`],
      ['What ShareTexts does instead', `Both devices meet in a browser room. The iPhone can send text, links, photos, videos, and files to the PC. After the room connects, the PC can also send something back; Send and Receive only choose how the room starts.`],
      ['Before a large transfer', `Keep Safari visible on the iPhone and keep both devices awake until the transfer finishes. iOS can pause a background tab. A weak mobile network or limited browser memory can make very large videos slow.`],
    ],
    steps: flow('the iPhone', 'the Windows PC'),
    faq: [
      ['Do I need iTunes or a cable?', 'No. The transfer happens in the two browsers. iTunes, iCloud for Windows, and a USB cable are not required.'],
      ['Does the Windows PC need an app?', 'No. Use Edge, Chrome, Firefox, or another modern browser on the PC.'],
      ['Can the PC send files back to the iPhone?', 'Yes. After the room connects, either device can use the same composer to send text, links, photos, videos, or files.'],
      ['Do both devices need the same Wi-Fi network?', 'No. Both devices need internet access, but they can be on different networks.'],
      ['Is the transfer private?', privacy],
    ],
    related: [['/windows-to-iphone', 'Windows to iPhone'], ['/phone-to-laptop-without-cable', 'Phone to laptop without a cable'], ['/browser-sharing', 'Browser sharing compared'], ['/guides/transfer-photos-without-an-app.html', 'Photos without installing an app'], ['/guides/compare-device-sharing.html', 'Compare built-in sharing']],
  },
  {
    slug: 'windows-to-iphone', path: '/windows-to-iphone',
    title: 'How to send files from Windows to iPhone in a browser',
    description: 'Move photos, documents, videos, links, and files from a Windows PC to an iPhone without iTunes, a cable, or an account. Pair in a browser with a code.',
    h1: 'How to send files from Windows to iPhone',
    lead: 'Open sharetexts.online on the Windows PC and the iPhone. Choose Send on the PC, join from the iPhone with the QR code or six-digit code, then send the file. Save or download it on the iPhone when it arrives. Keep both browser tabs open until the transfer finishes.',
    native: [
      ['Why Windows does not join Apple device sharing', `Apple device sharing belongs to iOS, iPadOS, and macOS. Windows does not include a receiver for it, and an iPhone cannot use Quick Share for Windows. That leaves a cable, a cloud service, email, or a browser room.`],
      ['What changes in the reverse direction', `The PC starts as the sender, but the room is two-way after pairing. You can reply from the iPhone with a photo, a note, or a file using the same composer.`],
      ['Where received items go', `ShareTexts shows the received item in the browser. Use its download or save control, then open the copy from the browser downloads list or the iPhone's Files app. Save anything you want to keep before closing the room.`],
    ],
    steps: flow('the Windows PC', 'the iPhone'),
    faq: [
      ['Do I need iTunes on Windows?', 'No. ShareTexts uses the browsers on both devices, not iTunes or device synchronization.'],
      ['Can I send a photo from the PC to the iPhone?', 'Yes. Choose the photo on the PC and send it. When it arrives on the iPhone, use the save or download control shown with the item.'],
      ['Does the iPhone need Safari?', 'Safari works, and another modern iPhone browser can also work. Keep the browser visible while the item arrives.'],
      ['Can I send text instead of a file?', 'Yes. Type or paste text into the same composer. Links, photos, videos, audio, and files use the same room.'],
      ['Is this the same as syncing?', 'No. ShareTexts moves the items you choose into a temporary room. It does not synchronize libraries or keep the devices paired forever.'],
    ],
    related: [['/iphone-to-windows', 'iPhone to Windows'], ['/android-to-mac', 'Android to Mac'], ['/phone-to-laptop-without-cable', 'Phone to laptop without a cable'], ['/browser-sharing', 'Browser sharing compared'], ['/guides/compare-device-sharing.html', 'Compare built-in sharing']],
  },
  {
    slug: 'android-to-mac', path: '/android-to-mac',
    title: 'How to send files from Android to Mac without a cable',
    description: 'Send photos, videos, documents, links, and files from Android to a Mac in the browser. No Android app install, cable, account, or cloud upload step.',
    h1: 'How to send files from Android to Mac',
    lead: 'If the Android phone supports direct sharing to Apple devices and both devices are nearby, use that built-in path. Otherwise open sharetexts.online in the Android and Mac browsers, choose Send on Android, join from the Mac with the QR code or six-digit code, then download the item.',
    native: [
      ['Why support depends on the phone', `macOS does not include a general Quick Share receiver. Some supported Android phones can still send nearby to a Mac through Apple's built-in sharing after the Mac is made visible to everyone for 10 minutes. Check the Android model before relying on that path.`],
      ['What ShareTexts uses instead', `Chrome on Android and Safari, Chrome, Edge, or Firefox on the Mac already know how to use the web. The room pairs those browsers with a QR code, link, or six digits; no account is created. It also works when the phone is unsupported or the devices are not nearby.`],
      ['Before you send a large video', `Keep the Android browser and the Mac browser open and awake until the transfer finishes. Browser memory, free storage, and network stability matter more than the file type.`],
    ],
    steps: flow('the Android phone', 'the Mac'),
    faq: [
      ['Do I need to install an Android app?', 'No. Chrome or another modern browser on the Android phone is enough.'],
      ['Does Quick Share work on a Mac?', 'Sometimes. Quick Share can send to a Mac from supported Android phones when both devices are nearby. Set Apple device sharing to “Everyone for 10 minutes” on the Mac. macOS does not include a general Quick Share receiver, and unsupported Android phones cannot use that path.'],
      ['Can the Mac send something back?', 'Yes. After the room connects, either device can send text, links, photos, videos, or files from the same composer.'],
      ['Do the devices need the same network?', 'No. They need internet access, but they do not need to share Wi-Fi.'],
      ['Is the file uploaded to a cloud drive first?', 'No cloud-drive upload step is required. Live rooms are temporary and encrypted in transit; encrypted traffic uses the relay when a direct connection is not possible.'],
    ],
    related: [['/android-to-linux', 'Android to Linux'], ['/android-to-iphone', 'Android to iPhone'], ['/phone-to-laptop-without-cable', 'Phone to laptop without a cable'], ['/browser-sharing', 'Browser sharing compared'], ['/guides/compare-quick-share.html', 'Compare Quick Share']],
  },
  {
    slug: 'android-to-linux', path: '/android-to-linux',
    title: 'How to send files from Android to Linux in a browser',
    description: 'Move photos, videos, text, links, and files from Android to a Linux laptop without a cable or account. Pair the browsers with a QR code or six digits.',
    h1: 'How to send files from Android to Linux',
    lead: 'Open sharetexts.online on the Android phone and the Linux computer. Choose Send on Android, join from Linux with the QR code or six-digit code, then send the item. Download it in the Linux browser when it arrives. Keep both browser tabs open while the bytes move.',
    native: [
      ['Why there is no shared built-in answer', `Android's Quick Share does not ship as a Linux desktop receiver. Apple device sharing does not include Linux either. Tools such as KDE Connect can be useful, but they ask you to install and pair software before the first transfer.`],
      ['What a browser room changes', `The Linux browser and Android browser are the only required pieces. That helps on a work computer, a fresh Linux install, or a machine where you do not want to install a permanent companion app.`],
      ['Know the browser limits', `Keep both tabs open while bytes move. Large files depend on browser memory, free storage, and the network. If the transfer reports failure, retry it after checking the connection.`],
    ],
    steps: flow('the Android phone', 'the Linux computer'),
    faq: [
      ['Does Linux need a package install?', 'No package install is required for ShareTexts. Use a modern browser such as Firefox or Chrome.'],
      ['Does this replace KDE Connect?', 'Not for everything. KDE Connect can integrate devices more deeply after installation. ShareTexts is for moving chosen text, links, photos, videos, and files in a browser without that setup.'],
      ['Can I send from Linux back to Android?', 'Yes. Once the room is connected, the Linux computer can use the same composer to send back text, links, photos, videos, or files.'],
      ['Does it work across different networks?', 'Yes, when both devices have internet access. The connection can be direct when possible or use the encrypted relay path.'],
      ['Is this a backup tool?', 'No. A live room is temporary. Save the files you receive before closing the room.'],
    ],
    related: [['/android-to-mac', 'Android to Mac'], ['/android-to-iphone', 'Android to iPhone'], ['/phone-to-laptop-without-cable', 'Phone to laptop without a cable'], ['/browser-sharing', 'Browser sharing compared'], ['/guides/compare-quick-share.html', 'Compare Quick Share']],
  },
  {
    slug: 'phone-to-laptop-without-cable', path: '/phone-to-laptop-without-cable',
    title: 'How to send photos from phone to laptop without a cable',
    description: 'Move photos, videos, links, text, and files from a phone to a laptop without USB. Use a browser room with a QR code or six-digit code and no account.',
    h1: 'How to send photos and files from phone to laptop without a cable',
    lead: 'Open sharetexts.online on the phone and the laptop. Choose Send on the phone, join from the laptop with the QR code or six-digit code, then choose the photos or files. Download them on the laptop when they arrive. Keep both browser tabs open until the transfer finishes.',
    native: [
      ['Why the cable-free answer depends on the devices', `Apple device sharing is simple between Apple devices. Quick Share is simple between supported nearby Android devices, Windows PCs, and some Apple devices. iPhone to Windows and Android to Linux remain outside that path, while Android to Mac support depends on the exact Android phone.`],
      ['One flow for mixed devices', `A browser room gives the same send flow on iPhone, Android, Windows, Mac, Linux, and ChromeOS. It is useful for a few photos, a document, a video, a link, or a note you need on the larger screen.`],
      ['What to check before sending', `Both devices need internet access. Keep both browser tabs visible and the devices awake until the transfer finishes, then save the copies you want to keep.`],
    ],
    steps: flow('the phone', 'the laptop'),
    faq: [
      ['Can I do this without installing an app?', 'Yes. The phone and laptop use their browsers. No account or email is required.'],
      ['Does it work for iPhone to Windows?', "Yes. That pair is one of the clearest uses because Apple device sharing does not reach Windows and Quick Share does not receive from an iPhone."],
      ['Does it work for Android to Mac?', 'Yes. If the Android phone supports direct sharing to Apple devices and both devices are nearby, use that built-in path. Otherwise, or when they are apart, the browser-room flow works.'],
      ['Can the laptop send something back?', 'Yes. After pairing, the room is two-way. The laptop can answer with text, a link, a photo, or a file in the same composer.'],
      ['What happens when I close the room?', 'The live room is temporary. Items already downloaded or explicitly saved remain on that device; save anything important before closing the room.'],
    ],
    related: [['/iphone-to-windows', 'iPhone to Windows'], ['/windows-to-iphone', 'Windows to iPhone'], ['/android-to-mac', 'Android to Mac'], ['/android-to-linux', 'Android to Linux'], ['/guides/compare-device-sharing.html', 'Compare built-in sharing']],
  },
  {
    slug: 'android-to-iphone', path: '/android-to-iphone',
    title: 'How to send files from Android to iPhone without a cable',
    description: 'Move photos, videos, text, links, and files between Android and iPhone in the browser. Pair with a QR code or six-digit code; no app install or account.',
    h1: 'How to send files from Android to iPhone',
    lead: 'If the Android phone supports direct sharing to Apple devices and both phones are nearby, use that built-in path. Otherwise open sharetexts.online on both phones, choose Send on Android, join from the iPhone with the QR code or six-digit code, then send and save the item.',
    native: [
      ['Check the built-in nearby path first', `Some supported Android phones can send directly to an iPhone through Quick Share and Apple's built-in sharing. Both phones must be nearby, the iPhone must be visible to everyone for 10 minutes, and the Android model must support the feature.`],
      ['Where ShareTexts fits', `The browser on each phone is common ground when the Android model is unsupported, the phones are not nearby, or you do not want to change visibility settings. ShareTexts uses that browser for text, links, photos, videos, audio, and files. After pairing, either phone can send to the other.`],
      ['The iPhone constraint', `iOS can pause a browser tab when it leaves the foreground. Keep the iPhone browser visible during large transfers, and save the received copy before closing the room.`],
    ],
    steps: flow('the Android phone', 'the iPhone'),
    faq: [
      ['Do both phones need an app?', 'No. Both phones can use the browser they already have.'],
      ['Can Quick Share do this without a browser?', 'Yes, on supported Android phones when both devices are nearby. Set Apple device sharing to “Everyone for 10 minutes” on the iPhone and accept the transfer there. Unsupported Android phones do not have that path.'],
      ['Can the iPhone send back to Android?', 'Yes. After the room connects, either phone can send from the same composer.'],
      ['Do the phones need the same Wi-Fi network?', 'No. They need internet access, but they can be on different networks.'],
      ['Will photos keep their original quality?', 'ShareTexts sends the file the browser receives without compressing it. The phone picker may offer a converted or resized version before ShareTexts receives the selection.'],
      ['Is the room permanent?', 'No. A live room is temporary. Save received items you want to keep before closing it.'],
    ],
    related: [['/iphone-to-windows', 'iPhone to Windows'], ['/android-to-mac', 'Android to Mac'], ['/phone-to-laptop-without-cable', 'Phone to laptop without a cable'], ['/browser-sharing', 'Browser sharing compared'], ['/guides/compare-quick-share.html', 'Compare Quick Share']],
  },
  {
    slug: 'browser-sharing', path: '/browser-sharing',
    title: 'Share files across iPhone, Android, Windows, Mac, and Linux in a browser',
    description: 'How browser sharing compares with Apple device sharing and Quick Share, when native tools win, and how ShareTexts covers mixed devices with no app install or account.',
    h1: 'Share files across devices with a browser',
    lead: 'Apple device sharing and Quick Share are useful on supported nearby devices, but they do not cover iPhone to Windows or Android to Linux, and Android to Mac depends on the phone. Open sharetexts.online on both devices and pair with a QR code or six-digit code to share across that boundary.',
    native: [
      ['Where native sharing is better', `Apple device sharing can move large files quickly between nearby Apple devices, sometimes without using the internet. Quick Share is a good built-in answer between supported nearby Android devices, Windows PCs, and some Apple devices. Use those tools when both devices support the transfer.`],
      ['Where a browser is the common ground', `A modern browser is already present on iPhone, Android, Windows, Mac, Linux, and ChromeOS. That makes it useful when support is missing, the devices are apart, installing an app is impossible, or the transfer is one-off.`],
      ['What ShareTexts honestly costs', `Both devices need internet access and a browser tab that stays open while the transfer runs. Nearby native sharing can be faster for large files. Browser memory, storage, and network quality still matter.`],
      ['Privacy, plainly', privacy],
    ],
    compare: [
      ['iPhone to Windows', 'No built-in Apple or Quick Share path', 'Works in the browsers'],
      ['Android to Mac', 'Support depends on the Android phone', 'Works in the browsers'],
      ['Android to Linux', 'No native shared receiver', 'Works in the browsers'],
      ['Apple to Apple nearby', 'Apple device sharing is often fastest', 'Browser room also works'],
      ['Supported Android to Apple nearby', 'Quick Share can be the built-in path', 'Browser room also works'],
      ['Install or account', 'Native tools are built in', 'No install or account'],
    ],
    steps: flow('one device', 'the other device'),
    faq: [
      ['Is browser sharing a replacement for Apple device sharing?', 'Not always. Built-in sharing is often better when both nearby devices support it. Browser sharing is most useful when support is missing, the devices are apart, or installing software is not an option.'],
      ['Does ShareTexts need internet?', 'Yes. Both devices need internet access, even when they are next to each other.'],
      ['Can more than two devices join?', 'Yes. More devices can join the same room, and the sender can choose recipients when the room offers device selection.'],
      ['Is it private?', privacy],
    ],
    related: [['/iphone-to-windows', 'iPhone to Windows'], ['/android-to-mac', 'Android to Mac'], ['/android-to-linux', 'Android to Linux'], ['/guides/compare-device-sharing.html', 'Compare built-in sharing'], ['/guides/compare-quick-share.html', 'Compare Quick Share']],
  },
];

function head(page) {
  const url = `${ORIGIN}${page.path}`;
  const graph = {
    '@context': 'https://schema.org', '@graph': [
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'ShareTexts', item: `${ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: 'Guides', item: `${ORIGIN}/guides` },
        { '@type': 'ListItem', position: 3, name: page.h1, item: url },
      ]},
      { '@type': 'FAQPage', mainEntity: page.faq.map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } })) },
    ],
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(page.title)}</title>
  <meta name="description" content="${esc(page.description)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${url}" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="ShareTexts" />
  <meta property="og:title" content="${esc(page.title)}" />
  <meta property="og:description" content="${esc(page.description)}" />
  <meta property="og:url" content="${url}" />
  <meta property="og:image" content="${ORIGIN}/og/sharetext-og-icon-v6.jpg" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:type" content="image/jpeg" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(page.title)}" />
  <meta name="twitter:description" content="${esc(page.description)}" />
  <meta name="twitter:image" content="${ORIGIN}/og/sharetext-og-icon-v6.jpg" />
  <link rel="icon" href="/favicon.ico?v=22" sizes="32x32" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png?v=21" />
  <script src="/guides/theme.js"></script>
  <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#181818" media="(prefers-color-scheme: dark)" />
  <link rel="stylesheet" href="/guides/_template.css" />
  <script type="application/ld+json">${JSON.stringify(graph)}</script>
</head>`;
}

function sections(page) {
  const custom = page.native.map(([h, text]) => `      <h2>${esc(h)}</h2>\n      <p>${esc(text)}</p>`).join('\n\n');
  const stepHtml = `      <h2>The exact ShareTexts flow</h2>\n      <ol class="steps">\n${page.steps.map(([h, p]) => `        <li><div><h3>${esc(h)}</h3><p>${esc(p)}</p></div></li>`).join('\n')}\n      </ol>`;
  const compare = page.compare ? `      <h2>Native sharing and browser sharing</h2>\n      <table>\n        <thead><tr><th scope="col">Case</th><th scope="col">Native tools</th><th scope="col">ShareTexts</th></tr></thead>\n        <tbody>\n${page.compare.map(row => `          <tr><td>${esc(row[0])}</td><td>${esc(row[1])}</td><td>${esc(row[2])}</td></tr>`).join('\n')}\n        </tbody>\n      </table>` : '';
  const notBest = `      <h2>When ShareTexts is not the best choice</h2>\n      <ul>\n${notBestChoices.map(([h, text]) => `        <li><strong>${esc(h)}:</strong> ${esc(text)}</li>`).join('\n')}\n      </ul>`;
  return `${custom}\n\n${compare ? `${compare}\n\n` : ''}${notBest}\n\n${stepHtml}`;
}

function body(page) {
  return `<body>
  <header class="header"><div class="header-inner">
    <a href="/" class="header-brand" aria-label="ShareTexts home">
      <img src="/brand/logo-glyph-orange.webp" alt="" width="20" height="20" />
      <span>ShareTexts</span>
    </a>
    <a href="/guides" class="header-back">← Guides</a>
  </div></header>
  <main class="container">
    <article>
      <nav class="st-crumb" aria-label="Breadcrumb">
        <a href="/">ShareTexts</a>
        <span aria-hidden="true">›</span>
        <a href="/guides">Guides</a>
        <span aria-hidden="true">›</span>
        <span aria-current="page">${esc(page.h1)}</span>
      </nav>
      <h1>${esc(page.h1)}</h1>
      <p class="subtitle">${esc(page.lead)}</p>
      <div class="callout">
        <p><strong>Quick answer:</strong> open <a href="/">ShareTexts</a> in both browsers, choose Send on one device, join with the QR code or six-digit code on the other, then send and save the item. No account is needed.</p>
      </div>

${sections(page)}

      <h2>Questions people ask</h2>
${page.faq.map(([q, a]) => `      <h3>${esc(q)}</h3>\n      <p>${esc(a)}</p>`).join('\n')}

      <p class="cta-row"><a href="/" class="cta">Open ShareTexts</a></p>

      <section class="related" aria-labelledby="related-guides">
        <h2 id="related-guides">Related guides</h2>
        <div class="related-links">
${page.related.map(([href, label]) => `          <a href="${href}">${esc(label)}</a>`).join('\n')}
        </div>
      </section>
    </article>
  </main>
  ${shellFooter}
</body>
</html>
`;
}

for (const page of PAGES) {
  const html = `${head(page)}\n${body(page)}`;
  fs.writeFileSync(`public/guides/${page.slug}.html`, html);
  console.log(`wrote public/guides/${page.slug}.html (${(html.length / 1024).toFixed(1)} kB)`);
}
