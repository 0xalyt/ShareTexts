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

const privacy = 'Live transfers are encrypted in transit. ShareTexts sends directly when it can; otherwise it passes encrypted data through its servers and can temporarily hold parts of a transfer for reconnecting devices. The service has the room secret and could read routed data. Save received files you want to keep.';
const REVIEWED_ISO = '2026-12-12';
const REVIEWED_LABEL = '12 December 2026';

const transferConstraints = [
  ['Live room', 'Both devices need internet access and an open browser tab at the same time.', 'Where the browser supports it, received files stream to browser-managed disk storage instead of memory, so multi-gigabyte transfers do not depend on the tab\'s memory ceiling. There is no server-side message history to reopen.'],
  ['Temporary Space', 'The server stores content for 6 hours to 30 days, or until the creator closes it.', 'Text items can be up to 512 KiB. Built-in file uploads can be up to 90 MiB each; larger multipart uploads depend on object-storage configuration.'],
  ['Hop', 'Browser-encrypted items can wait up to 30 days for your own linked devices.', 'Each item can be up to 190 MiB. Hop is not for sending to arbitrary recipients.'],
  ['Saved Items', 'Saving is explicit and happens only in the browser where you save.', 'Saved copies do not sync and have no automatic expiry.'],
];

const commonFaq = [
  ['What happens if the connection drops mid-transfer?', 'ShareTexts waits for the dropped device and resumes from the bytes that already arrived instead of starting over: a Wi-Fi hiccup or a network switch does not cost the transfer. Reopen ShareTexts on the dropped device and the transfer continues where it stopped.'],
  ['How large can the file be?', 'Live transfers have no fixed size cap: where the browser supports it, received files stream to browser-managed disk storage instead of memory, so gigabyte-sized videos move without the memory ceiling browser-held transfers hit. Free storage and connection quality still matter. Hop items can be up to 190 MiB; built-in Temporary Space file uploads can be up to 90 MiB each.'],
  ['Can the other device open it later?', 'A live room is for devices online together. For your own devices, link them with Hop; browser-encrypted items can wait up to 30 days. For people opening content later, use a Temporary Space; its server-stored content lasts 6 hours to 30 days or until the creator closes it.'],
];

const commonRelated = [
  ['/guides/security.html', 'Exact security and storage limits'],
  ['/guides/send-text-between-devices.html', 'Send text between devices'],
  ['/guides/temporary-spaces.html', 'Leave content in a Temporary Space'],
  ['/guides/hop-linked-devices.html', 'Link your devices with Hop'],
  ['/guides/troubleshooting.html', 'Fix a stalled transfer'],
];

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
    slug: 'send-a-file-without-an-account', path: '/guides/send-a-file-without-an-account.html',
    title: 'How to send a file without creating an account',
    description: 'Send a file between two browsers without an account or an app. Connect with a six-digit code or QR code and download the file on the other device.',
    h1: 'How to send a file without creating an account',
    lead: 'Open ShareTexts in the browser on each device. Choose Send on the device with the file, then join from the other device with the QR code or six-digit code. Attach the file and download it on the receiving device after it arrives. Neither person needs an account.',
    native: [
      ['Send to someone without asking them to sign up', 'Share the room code or link privately with the intended recipient. They can join in their browser without giving an email address. For a live transfer, both devices must be online at the same time; they can be on different networks.'],
    ],
    steps: [
      ...flow('the device with the file', 'the receiving device').slice(0, 3),
      ['Attach the file and download it', 'Use the attachment control to choose the file. Keep both tabs open until the transfer finishes, then download the file on the receiving device.'],
    ],
    faq: [
      ['Does the person receiving the file need an account?', 'No. They open ShareTexts in their browser and join with the QR code, six-digit code, or room link.'],
      ['Is the room link a public download link?', 'No. The link invites someone into the live room. Share it only with the intended recipient.'],
    ],
    related: [['/guides/how-to-transfer-files-from-phone-to-computer.html', 'Send a file from phone to computer'], ['/iphone-to-windows', 'iPhone to Windows'], ['/android-to-mac', 'Android to Mac']],
  },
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
    compareTitle: 'Ways to move files from iPhone to Windows',
    compareHeaders: ['Method', 'What it asks of you', 'When it fits'],
    compare: [
      ['ShareTexts browser room', 'Both devices online with browser tabs open; no account or install', 'One-off or repeated transfers across the Apple–Windows boundary'],
      ['USB cable and Windows device access', 'A cable, device trust prompts, and sometimes extra software or app-specific file sharing', 'Large camera-roll copies or situations without internet access'],
      ['iCloud or another cloud drive', 'An account, an upload, then a second download; the file is stored in that cloud account', 'Files you want to keep available later on several devices'],
      ['Apple sharing or Quick Share', 'A supported Apple or Android ecosystem combination', 'Not a general path for sending from an iPhone to Windows'],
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
    compareTitle: 'Ways to move files from Windows to iPhone',
    compareHeaders: ['Method', 'What it asks of you', 'When it fits'],
    compare: [
      ['ShareTexts browser room', 'Both browsers open and online; no account, cable, iTunes, or app install', 'Sending chosen documents, photos, videos, links, or text to the phone'],
      ['Cable or Apple device software', 'A cable, trust prompts, and the file-sharing rules of the Windows software or destination app', 'Large local copies or a device managed through Apple software'],
      ['Cloud storage', 'An account, upload time, then download time on the iPhone', 'Files that should remain available later or be shared with several people'],
      ['Email or messaging yourself', 'An account and a message/thread you may need to clean up later', 'Very small files where compression, clutter, and retention are acceptable'],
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
    compareTitle: 'Cable-free ways to move phone files to a laptop',
    compareHeaders: ['Method', 'What it asks of you', 'When it fits'],
    compare: [
      ['ShareTexts browser room', 'Both devices online with browser tabs open; no account or install', 'Mixed phone and laptop systems, guest computers, and one-off transfers'],
      ['Built-in nearby sharing', 'Both devices nearby and inside a supported Apple or Android/Windows combination', 'Large local transfers when the exact combination is supported'],
      ['USB cable', 'A working cable, unlock and trust prompts, and sometimes extra software', 'Large camera-roll copies or no internet access'],
      ['Cloud storage', 'An account, upload time, then download time; a server copy remains until deleted', 'Later access, sharing with several people, or a lasting folder'],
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
    slug: 'send-text-between-devices', path: '/guides/send-text-between-devices.html',
    title: 'How to send text from phone to laptop without an app',
    description: 'Copy a link, note, code snippet, or message from phone to laptop in the browser. No account, cable, or app install; choose live, later, or linked-device delivery.',
    h1: 'How to send text from phone to laptop without an app',
    lead: 'Open sharetexts.online on the phone and laptop, connect them with the QR code or six-digit code, paste the text, and choose Send. Use the copy control on the receiving device. No account, cable, app install, email thread, or messaging-yourself workaround is needed.',
    native: [
      ['Why copying text across devices is awkward', `Apple's universal clipboard does not reach Windows or Linux. Android clipboard sharing depends on the devices and accounts involved. Email, chat, and cloud notes work, but they leave threads, require sign-in, and turn a ten-second copy job into a search later.`],
      ['Use the right kind of delivery', `Use a live room when both devices are open now. Use a Temporary Space when someone should open the text later; that content is stored on the server until closure or expiry. Use Hop when your own linked devices should collect browser-encrypted text after coming back online. Saved Items are only local copies in one browser.`],
      ['What the live room is good for', `Links, addresses, one-time codes you are allowed to move, commands, configuration snippets, paragraphs, error messages, and drafts can use the same composer. The receiving device can copy the exact text instead of relying on a screenshot or retyping it.`],
      ['Be careful with secrets', `A room code, QR code, or link is an invitation. Share it only with the intended device or person. Live transfers are encrypted in transit, but ShareTexts has the room secret and could read routed data when the encrypted relay path is used. Do not treat the service as a password manager or zero-knowledge secret store.`],
    ],
    compareTitle: 'Ways to move text between phone and laptop',
    compareHeaders: ['Method', 'Where the text waits', 'Best use'],
    compare: [
      ['ShareTexts live room', 'No server-side message history to reopen; both devices are present', 'Copying a link, note, command, or snippet right now'],
      ['ShareTexts Temporary Space', 'On the ShareTexts server for 6 hours to 30 days or until closed', 'Text or links several people may open later'],
      ['ShareTexts Hop', 'Browser-encrypted on the server for up to 30 days while waiting for linked devices', 'Sending text between your own devices when one is offline'],
      ['Email or chat yourself', 'In that email or chat account until you delete it', 'Occasional text where retention and account sign-in do not matter'],
      ['Cloud notes', 'In the note provider account and sync service', 'Documents you intentionally want synchronized and editable'],
    ],
    steps: [
      ['Open ShareTexts on both devices', 'Use the browser already on the phone and laptop. Go to sharetexts.online on both; no account or email is needed.'],
      ['Connect the two devices', 'Choose Send on one device. On the other, choose Receive and scan the QR code or type the six digits. A room link also works.'],
      ['Paste and send the text', 'Paste the link, note, command, code, or paragraph into the composer and choose Send. Keep both tabs open until it appears.'],
      ['Copy it where it arrives', 'Use the copy control on the receiving device, then paste it into the destination app. Save it explicitly only if you want a copy in that browser.'],
    ],
    faq: [
      ['Does this work from iPhone to Windows?', 'Yes. Use Safari or another modern browser on the iPhone and a modern browser on Windows. No Apple ID, Microsoft account, iTunes, or cable is required.'],
      ['Does this work from Android to Mac or Linux?', 'Yes. The browsers are the common ground, so the phone and laptop do not need matching brands or accounts.'],
      ['Do the devices need the same Wi-Fi network?', 'No. They need internet access. Nearby is an optional same-network shortcut; the QR code, six-digit code, and room link can connect devices on different networks.'],
      ['Is this automatic clipboard synchronization?', 'No. In a live room you choose what to send. That is deliberate: copying something on one device does not silently send it to the other.'],
      ['Can the laptop send text back to the phone?', 'Yes. After the room connects, either device can use the same composer to send text, links, photos, videos, or files.'],
      ['How long can the text be?', 'Ordinary links, notes, commands, and snippets fit the live-room flow. Very long text can hit browser or relay limits; split it or send it as a text file. Temporary Space text items can be up to 512 KiB.'],
      ['Is the text private?', privacy],
    ],
    related: [['/guides/share-clipboard-between-phone-and-pc.html', 'Copy text across phone and PC'], ['/phone-to-laptop-without-cable', 'Phone to laptop without a cable'], ['/iphone-to-windows', 'iPhone to Windows'], ['/windows-to-iphone', 'Windows to iPhone'], ['/guides/temporary-spaces.html', 'Temporary Spaces']],
  },
  {
    slug: 'snapdrop-alternative', path: '/snapdrop-alternative',
    title: 'Snapdrop alternatives compared: PairDrop, ShareDrop, ShareTexts',
    description: 'A candid comparison of Snapdrop, ShareDrop, PairDrop, and ShareTexts for browser file transfer, text sharing, cross-network pairing, storage, and later delivery.',
    h1: 'Snapdrop alternatives compared',
    lead: 'PairDrop is the closest open-source Snapdrop-style choice for local discovery and self-hosting. Snapdrop and ShareDrop now describe direct browser transfer plus optional LimeWire links. ShareTexts fits when you want one browser tool for text, files, cross-network rooms, Temporary Spaces, and linked-device delivery.',
    native: [
      ['What changed around Snapdrop', `Snapdrop began as a browser page for local device-to-device sharing. Its official repository says the project was acquired by LimeWire and that the classic code remains available for self-hosting. The current Snapdrop and ShareDrop pages describe direct transfer and optional LimeWire links as separate paths.`],
      ['The closest Snapdrop-style alternative', `PairDrop is the clearest successor for people who want the familiar same-network radar, open-source code, self-hosting, temporary public rooms, or persistent device pairing. If those are your requirements, choose PairDrop rather than ShareTexts.`],
      ['Where ShareTexts is different', `ShareTexts is not a clone of the classic radar page. It uses time-bounded Nearby visibility, six-digit codes, QR codes, and room links for live transfers. It also covers text and links, server-backed Temporary Spaces for later access, and Hop for encrypted items waiting on your own linked devices.`],
      ['The honest network trade-off', `Snapdrop's current pages say a blocked direct transfer is not silently relayed. PairDrop documents direct WebRTC and TURN fallback in some network situations. ShareTexts chooses availability: when a direct connection is impossible, encrypted data can pass through its servers. The service has the room secret and could read routed data.`],
    ],
    compareTitle: 'Snapdrop, ShareDrop, PairDrop, and ShareTexts side by side',
    compareHeaders: ['Question', 'Snapdrop / ShareDrop', 'PairDrop', 'ShareTexts'],
    compare: [
      ['Browser use without an account', 'Yes, for direct transfer; optional links are provided through LimeWire', 'Yes, on the public instance or a self-hosted instance', 'Yes; open the site and pair with a code, QR code, link, or Nearby'],
      ['Same-network discovery', 'Automatic discovery is central to the current product', 'Automatic local discovery is central', 'Nearby starts for 10 minutes when ShareTexts is open outside a room, unless turned off; it is same-network only and codes always remain available'],
      ['Across different networks', 'Current pages describe linked devices and optional stored links', 'Temporary public rooms and persistent pairing can cross networks', 'Room codes, QR codes, and links work across networks when both devices are online'],
      ['If direct connection fails', 'Current pages say the transfer is not silently relayed', 'The documentation describes TURN fallback for some paired/NAT situations', 'Encrypted data can use the relay; the service has the room secret and could read routed data'],
      ['Large file handling', 'Their pages guide about 500 MB to a phone and a few GB to a computer, with the file held in browser memory', 'Not documented in the pages reviewed for this comparison', 'Received files stream to browser-managed disk storage where the browser supports it, so gigabyte-sized transfers do not depend on the memory ceiling browser-held transfers hit'],
      ['When the connection drops', 'Not documented in the pages reviewed for this comparison', 'Not documented in the pages reviewed for this comparison', 'Waits for the dropped device and resumes from the bytes that already arrived instead of starting over'],
      ['Text and links', 'Primarily presented around files', 'Supports messages as well as files', 'Text, links, photos, videos, audio, and files share one composer'],
      ['Open later', 'Optional LimeWire links can wait for a recipient', 'Live transfer remains the center of the product', 'Temporary Spaces are server-backed for 6 hours to 30 days; Hop can wait up to 30 days for linked devices'],
      ['Self-hosting', 'Classic Snapdrop source remains available; current hosted pairing server is not the same thing', 'Open-source self-hosting is a core reason to choose it', 'Use the hosted product; do not choose ShareTexts when self-hosting is the requirement'],
    ],
    steps: flow('the first device', 'the second device'),
    faq: [
      ['Is ShareTexts the closest replacement for classic Snapdrop?', 'No. PairDrop is closer when you want the same-network radar, open-source code, or self-hosting. ShareTexts is a better fit when text, cross-network rooms, Temporary Spaces, or linked-device delivery matter more.'],
      ['Does ShareTexts discover every nearby device automatically?', 'No. It can discover devices that are open, visible, and appear to be on the same network. Opening ShareTexts outside a room starts visibility for up to 10 minutes unless it was turned off. A six-digit code, QR scan, or room link is the dependable path.'],
      ['Is ShareTexts direct-only?', privacy],
      ['Which tool should I self-host?', 'Choose PairDrop or classic Snapdrop when self-hosting is the main requirement. ShareTexts is the hosted browser product compared here.'],
    ],
    sources: [
      ['https://github.com/SnapDrop/snapdrop/', 'Snapdrop repository and acquisition notice'],
      ['https://snapdrop.net/', 'Current Snapdrop direct-transfer explanation'],
      ['https://sharedrop.io/', 'Current ShareDrop direct-transfer and link explanation'],
      ['https://github.com/schlagmichdoch/PairDrop/', 'PairDrop README'],
      ['https://github.com/schlagmichdoch/PairDrop/blob/HEAD/docs/faq.md', 'PairDrop connection and TURN documentation'],
    ],
    related: [['/guides/compare-pairdrop.html', 'ShareTexts and PairDrop'], ['/browser-sharing', 'Browser sharing compared'], ['/guides/compare-localsend.html', 'ShareTexts and LocalSend'], ['/iphone-to-windows', 'iPhone to Windows'], ['/phone-to-laptop-without-cable', 'Phone to laptop without a cable']],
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
    steps: flow('the first device', 'the second device'),
    faq: [
      ['Is browser sharing a replacement for Apple device sharing?', 'Not always. Built-in sharing is often better when both nearby devices support it. Browser sharing is most useful when support is missing, the devices are apart, or installing software is not an option.'],
      ['Does ShareTexts need internet?', 'Yes. Both devices need internet access, even when they are next to each other.'],
      ['Can more than two devices join?', 'Yes. More devices can join the same room, and the sender can choose recipients when the room offers device selection.'],
      ['Is it private?', privacy],
    ],
    related: [['/iphone-to-windows', 'iPhone to Windows'], ['/android-to-mac', 'Android to Mac'], ['/android-to-linux', 'Android to Linux'], ['/snapdrop-alternative', 'Snapdrop alternatives compared'], ['/guides/compare-device-sharing.html', 'Compare built-in sharing'], ['/guides/compare-quick-share.html', 'Compare Quick Share']],
  },
];

function faqsFor(page) {
  const seen = new Set();
  return [...page.faq, ...commonFaq].filter(([question]) => {
    if (seen.has(question)) return false;
    seen.add(question);
    return true;
  });
}

function relatedFor(page) {
  const seen = new Set();
  return [...page.related, ...commonRelated].filter(([href]) => {
    if (seen.has(href)) return false;
    seen.add(href);
    return true;
  });
}

function head(page) {
  const url = `${ORIGIN}${page.path}`;
  const faqs = faqsFor(page);
  const graph = {
    '@context': 'https://schema.org', '@graph': [
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'ShareTexts', item: `${ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: 'Guides', item: `${ORIGIN}/guides` },
        { '@type': 'ListItem', position: 3, name: page.h1, item: url },
      ]},
      { '@type': 'TechArticle', headline: page.h1, description: page.description, dateModified: REVIEWED_ISO, author: { '@type': 'Organization', name: 'ShareTexts', url: `${ORIGIN}/` }, mainEntityOfPage: url },
      { '@type': 'HowTo', name: page.h1, description: page.lead, step: page.steps.map(([name, text], index) => ({ '@type': 'HowToStep', position: index + 1, name, text })) },
      { '@type': 'FAQPage', mainEntity: faqs.map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } })) },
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
  const headers = page.compareHeaders ?? ['Case', 'Native tools', 'ShareTexts'];
  const compare = page.compare ? `      <h2>${esc(page.compareTitle ?? 'Native sharing and browser sharing')}</h2>\n      <table>\n        <thead><tr>${headers.map(h => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>\n        <tbody>\n${page.compare.map(row => `          <tr>${row.map(cell => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('\n')}\n        </tbody>\n      </table>` : '';
  const constraints = `      <h2>Exact limits before you start</h2>\n      <table>\n        <thead><tr><th scope="col">ShareTexts mode</th><th scope="col">Availability</th><th scope="col">Size and storage truth</th></tr></thead>\n        <tbody>\n${transferConstraints.map(row => `          <tr><td>${esc(row[0])}</td><td>${esc(row[1])}</td><td>${esc(row[2])}</td></tr>`).join('\n')}\n        </tbody>\n      </table>\n      <p>These modes are different tools. Do not treat a live room as storage, a Temporary Space as zero-knowledge, or Hop as a backup.</p>`;
  const notBest = `      <h2>When ShareTexts is not the best choice</h2>\n      <ul>\n${notBestChoices.map(([h, text]) => `        <li><strong>${esc(h)}:</strong> ${esc(text)}</li>`).join('\n')}\n      </ul>`;
  const sources = page.sources ? `      <h2>Sources checked</h2>\n      <ul>\n${page.sources.map(([href, label]) => `        <li><a href="${href}" target="_blank" rel="noopener noreferrer">${esc(label)}</a></li>`).join('\n')}\n      </ul>` : '';
  return `${custom}\n\n${compare ? `${compare}\n\n` : ''}${constraints}\n\n${notBest}\n\n${stepHtml}${sources ? `\n\n${sources}` : ''}`;
}

function body(page) {
  const faqs = faqsFor(page);
  const related = relatedFor(page);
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
      <p class="muted" style="font-size:13px;margin-top:-12px">Guide last checked ${REVIEWED_LABEL}. Limits reflect the current ShareTexts documentation, not competitor claims.</p>
      <div class="callout">
        <p><strong>Quick answer:</strong> open <a href="/">ShareTexts</a> in both browsers, choose Send on one device, join with the QR code or six-digit code on the other, then send and save the item. No account is needed.</p>
      </div>

${sections(page)}

      <h2>Questions people ask</h2>
${faqs.map(([q, a]) => `      <h3>${esc(q)}</h3>\n      <p>${esc(a)}</p>`).join('\n')}

      <p class="cta-row"><a href="/" class="cta">Open ShareTexts</a></p>

      <section class="related" aria-labelledby="related-guides">
        <h2 id="related-guides">Related guides</h2>
        <div class="related-links">
${related.map(([href, label]) => `          <a href="${href}">${esc(label)}</a>`).join('\n')}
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
