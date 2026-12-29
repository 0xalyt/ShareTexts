# Device portraits and company marks

Nearby cards use real studio product photos, not vector silhouettes.

Family fallbacks in this folder (used when the browser hides the exact model):

- `iphone.webp` / `phone.webp` — iPhone 16 press render via the same-origin device-image lookup (GSMArena)
- `android.webp` — Pixel 9 press render (GSMArena)
- `ipad.webp` / `tablet.webp` — iPad Pro press render (GSMArena)
- `macbook.webp` — MacBook Pro studio render
- `imac.webp` — iMac studio render
- `windows-laptop.webp` / `desktop.webp` — ThinkPad X1 studio render (Lenovo)

Exact-model photos still load at runtime from `/api/device-image`. GSMArena, Apple, and Lenovo retain their trademarks.

# Device company marks

Official brand SVGs from [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0 1.0 Universal): Apple, Android, Samsung, Google, Microsoft, Linux, Xiaomi, OnePlus, Motorola, Huawei, LG, Sony, Dell, HP, Lenovo, ASUS, Acer, and MSI. Monochrome fill (`#1d1d1f`) is applied for light mode and inverted via CSS in dark mode.

All logos and trademarks belong to their respective owners. They identify device and platform brands whose phones, tablets, and computers run ShareTexts in the browser, not endorsements.
