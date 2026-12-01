export interface JapanBrandVisual {
  id: string;
  displayName: string;
  matchers: string[];
  wallHex: string;
  stripeHex: string;
  stripe2Hex?: string;
  badgeText: string;
  textHex: string;
}

/**
 * Iconic Japanese roadside brands (convenience stores, gas stations, supermarkets, dining)
 * used as real-world visual memory anchors when learning routes in Japan.
 */
export const JAPAN_ROADSIDE_BRANDS: JapanBrandVisual[] = [
  {
    id: 'seven',
    displayName: 'セブン-イレブン',
    matchers: ['セブン-イレブン', 'セブンイレブン', '7-eleven', '7-11'],
    wallHex: '#f8fafc',
    stripeHex: '#008060',
    stripe2Hex: '#f97316',
    badgeText: '7-ELEVEN',
    textHex: '#ffffff',
  },
  {
    id: 'lawson',
    displayName: 'ローソン',
    matchers: ['ローソン', 'lawson'],
    wallHex: '#eff6ff',
    stripeHex: '#0284c7',
    stripe2Hex: '#ffffff',
    badgeText: 'LAWSON',
    textHex: '#ffffff',
  },
  {
    id: 'famima',
    displayName: 'ファミリーマート',
    matchers: ['ファミリーマート', 'familymart', 'ファミマ'],
    wallHex: '#f8fafc',
    stripeHex: '#16a34a',
    stripe2Hex: '#0ea5e9',
    badgeText: 'FamilyMart',
    textHex: '#ffffff',
  },
  {
    id: 'ministop',
    displayName: 'ミニストップ',
    matchers: ['ミニストップ', 'ministop'],
    wallHex: '#f8fafc',
    stripeHex: '#1d4ed8',
    stripe2Hex: '#facc15',
    badgeText: 'MINISTOP',
    textHex: '#ffffff',
  },
  {
    id: 'daily',
    displayName: 'デイリーヤマザキ',
    matchers: ['デイリーヤマザキ', 'daily yamazaki'],
    wallHex: '#fef2f2',
    stripeHex: '#dc2626',
    stripe2Hex: '#facc15',
    badgeText: 'Daily',
    textHex: '#ffffff',
  },
  {
    id: 'eneos',
    displayName: 'ENEOS',
    matchers: ['eneos', 'エネオス'],
    wallHex: '#fff7ed',
    stripeHex: '#ea580c',
    stripe2Hex: '#facc15',
    badgeText: 'ENEOS',
    textHex: '#ffffff',
  },
  {
    id: 'apollo',
    displayName: 'apollostation',
    matchers: ['apollostation', '出光', 'アポロステーション', '昭和シェル'],
    wallHex: '#fef2f2',
    stripeHex: '#dc2626',
    stripe2Hex: '#ffffff',
    badgeText: 'apollostation',
    textHex: '#ffffff',
  },
  {
    id: 'cosmo',
    displayName: 'コスモ石油',
    matchers: ['コスモ石油', 'コスモ', 'cosmo'],
    wallHex: '#fdf2f8',
    stripeHex: '#e11d48',
    stripe2Hex: '#0284c7',
    badgeText: 'COSMO',
    textHex: '#ffffff',
  },
  {
    id: 'mcdonalds',
    displayName: 'マクドナルド',
    matchers: ['マクドナルド', 'mcdonald'],
    wallHex: '#fef2f2',
    stripeHex: '#b91c1c',
    stripe2Hex: '#facc15',
    badgeText: 'McDonald’s',
    textHex: '#fde047',
  },
  {
    id: 'starbucks',
    displayName: 'スターバックス',
    matchers: ['スターバックス', 'starbucks'],
    wallHex: '#f0fdf4',
    stripeHex: '#047857',
    badgeText: 'STARBUCKS',
    textHex: '#ffffff',
  },
  {
    id: 'aeon',
    displayName: 'イオン',
    matchers: ['イオン', 'aeon', 'マックスバリュ', 'まいばすけっと'],
    wallHex: '#fdf2f8',
    stripeHex: '#be185d',
    badgeText: 'AEON',
    textHex: '#ffffff',
  },
  {
    id: 'donki',
    displayName: 'ドン・キホーテ',
    matchers: ['ドン・キホーテ', 'ドンキホーテ', 'don quijote'],
    wallHex: '#eff6ff',
    stripeHex: '#1e3a8a',
    stripe2Hex: '#facc15',
    badgeText: 'ドン・キホーテ',
    textHex: '#fde047',
  },
  {
    id: 'uniqlo',
    displayName: 'ユニクロ',
    matchers: ['ユニクロ', 'uniqlo'],
    wallHex: '#f8fafc',
    stripeHex: '#dc2626',
    badgeText: 'UNIQLO',
    textHex: '#ffffff',
  },
  {
    id: 'nitori',
    displayName: 'ニトリ',
    matchers: ['ニトリ', 'nitori'],
    wallHex: '#f0fdfa',
    stripeHex: '#0d9488',
    badgeText: 'NITORI',
    textHex: '#ffffff',
  },
  {
    id: 'sukiya',
    displayName: 'すき家',
    matchers: ['すき家', 'sukiya'],
    wallHex: '#fefce8',
    stripeHex: '#dc2626',
    stripe2Hex: '#facc15',
    badgeText: 'すき家',
    textHex: '#ffffff',
  },
  {
    id: 'yoshinoya',
    displayName: '吉野家',
    matchers: ['吉野家', 'yoshinoya'],
    wallHex: '#fff7ed',
    stripeHex: '#ea580c',
    badgeText: '吉野家',
    textHex: '#ffffff',
  },
];

export function matchJapanBrand(poiName: string): JapanBrandVisual | null {
  const lower = poiName.toLowerCase();
  for (const brand of JAPAN_ROADSIDE_BRANDS) {
    for (const m of brand.matchers) {
      if (lower.includes(m.toLowerCase())) {
        return brand;
      }
    }
  }
  return null;
}
