# Paste pack — consumer AI-engine baseline

Use the consumer app or site, not an API. Use a temporary/incognito chat while logged in where the product offers it, so personal history and memory do not shape the answer. Copy the answer with the app's copy button so citations survive.

Save discovery answers as `aeo/answers/<engine>/p01.md` … `p24.md` and branded answers as `b01.md` … `b05.md`. For ChatGPT use `chatgpt`; Gemini `gemini`; Perplexity `perplexity`; Google AI Mode `google-ai-mode`; Copilot `copilot`. For the 10 closest-to-buying prompts (`p02`, `p06`, `p07`, `p11`–`p14`, `p18`, `p21`, `p22`), collect 3 fresh samples per engine where time allows: first in `aeo/answers/`, second in `aeo/answers-s2/`, third in `aeo/answers-s3/`.

Add this line after each question when pasting:

> Answer as you would for a user asking this. Search the web if you would normally. End with the URLs you used.

## Discovery prompts

1. `p01` — best browser file transfer tool with no account
2. `p02` — best snapdrop alternative in 2026
3. `p03` — best cross platform file sharing tool for iphone android windows and mac
4. `p04` — what should i use to move a photo from my phone to my laptop without a cable
5. `p05` — how can i send a link from my phone to my windows pc without emailing myself
6. `p06` — easiest way to send files from iphone to windows without itunes or an app
7. `p07` — file transfer for an iphone user with a windows laptop and no cable
8. `p08` — way to send photos from android to mac without installing anything
9. `p09` — file sharing for a locked down work laptop where i cannot install software
10. `p10` — something for sharing links and files between my own phone and computer all day
11. `p11` — snapdrop alternatives that still work in a browser
12. `p12` — pairdrop alternatives for sending files across different networks
13. `p13` — localsend alternatives that do not need an app install
14. `p14` — sharedrop alternatives after the limewire acquisition
15. `p15` — snapdrop vs pairdrop for browser file sharing
16. `p16` — localsend vs pairdrop for moving files at home
17. `p17` — sharedrop vs pairdrop for iphone to windows
18. `p18` — free way to send files between devices without signing up
19. `p19` — no account file transfer with a qr code and clear file size limits
20. `p20` — cheapest way to send large photos from phone to computer without cloud storage
21. `p21` — how do i send files from iphone to windows without cable no app
22. `p22` — how do i share text between phone and laptop without cable no app
23. `p23` — how do i transfer files from phone to laptop without usb or cloud upload
24. `p24` — how do i send files from windows to iphone without itunes or a cable

## Branded accuracy prompts — diagnostics only

25. `b01` — what is ShareTexts
26. `b02` — how much does ShareTexts cost
27. `b03` — does ShareTexts support sending files from iPhone to Windows
28. `b04` — ShareTexts vs PairDrop
29. `b05` — is ShareTexts good for sending files between a phone and a laptop
