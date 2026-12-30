/**
 * Hardware model-code lookup table for Android UA / UA-CH model identifiers
 * that browsers expose verbatim (e.g. `M2006C3MII` → `Redmi 9 Activ`).
 * Imported by deviceProfile, which itself loads lazily, so it stays off the entry chunk.
 */
export const MODEL_CODE_MAP: Record<string, string> = {
  // Xiaomi / Redmi / POCO
  'M2006C3MII': 'Redmi 9 Activ',
  // M2006C3MI is POCO C3 and M2006C3MNG is Redmi 9C NFC — deliberately not mapped to Redmi 9 Activ.
  'M2006C3MI': 'POCO C3',
  'M2006C3MNG': 'Redmi 9C NFC',
  'M2006C3MG': 'Redmi 9C',
  'M2006C3LG': 'Redmi 9A',
  'M2004J19AG': 'Redmi 9',
  'M2004J19G': 'Redmi 9',
  '220333QAG': 'Redmi 10C',
  '220733SL': 'Redmi A1',
  '23053RN02A': 'Redmi 12',
  '23129RAA4G': 'Redmi Note 13',
  '2312DRA50G': 'Redmi Note 13 Pro',
  '24090RA29G': 'Redmi Note 14 Pro',
  '2201117TG': 'Redmi Note 11',
  '23021RAAEG': 'Redmi Note 12',
  'M2101K6G': 'Redmi Note 10 Pro',
  '2211133G': 'Xiaomi 13',
  '23127PN0CG': 'Xiaomi 14',
  '23049PCD8G': 'POCO F5',
  '23113RKC6G': 'POCO F6',
  // Samsung Galaxy S / Z / A / Tab
  'SM-S928B': 'Galaxy S24 Ultra',
  'SM-S928U': 'Galaxy S24 Ultra',
  'SM-S926B': 'Galaxy S24+',
  'SM-S921B': 'Galaxy S24',
  'SM-S938B': 'Galaxy S25 Ultra',
  'SM-S931B': 'Galaxy S25',
  'SM-S918B': 'Galaxy S23 Ultra',
  'SM-S911B': 'Galaxy S23',
  'SM-S908B': 'Galaxy S22 Ultra',
  'SM-F956B': 'Galaxy Z Fold6',
  'SM-F741B': 'Galaxy Z Flip6',
  'SM-A556B': 'Galaxy A55 5G',
  'SM-A546B': 'Galaxy A54 5G',
  'SM-A356B': 'Galaxy A35 5G',
  'SM-X910': 'Galaxy Tab S9 Ultra',
  'SM-X710': 'Galaxy Tab S9',
  // Google Pixel
  'PIXEL 9 PRO XL': 'Pixel 9 Pro XL',
  'PIXEL 9 PRO': 'Pixel 9 Pro',
  'PIXEL 9': 'Pixel 9',
  'PIXEL 8 PRO': 'Pixel 8 Pro',
  'PIXEL 8A': 'Pixel 8a',
  'PIXEL 8': 'Pixel 8',
  'PIXEL 7 PRO': 'Pixel 7 Pro',
  'PIXEL 7A': 'Pixel 7a',
  'PIXEL 7': 'Pixel 7',
  'PIXEL 6A': 'Pixel 6a',
  // OnePlus / Nothing / Motorola
  'CPH2581': 'OnePlus 12',
  'CPH2609': 'OnePlus 12R',
  'CPH2653': 'OnePlus 13',
  'CPH2449': 'OnePlus 11',
  'A065': 'Nothing Phone (2)',
  'A142': 'Nothing Phone (2a)',
};
