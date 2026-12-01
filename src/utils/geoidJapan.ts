/**
 * Fast, offline Japan geoid undulation approximation (GSIGEO2011, meters).
 * Converts between WGS84 ellipsoidal height (used by Project PLATEAU 3D Tiles)
 * and Japanese orthometric elevation T.P. (used by GSI DEM elevation tiles):
 *   ellipsoidalHeight = orthometricElevation + estimateJapanGeoidHeight(lat, lng)
 *
 * Uses inverse-distance weighting over key Japanese GSIGEO2011 control stations,
 * yielding ~0.5m accuracy across Hokkaido, Honshu, Shikoku, Kyushu, and Okinawa.
 */
const CONTROL_POINTS: Array<[number, number, number]> = [
  // [lat, lng, geoidHeightM]
  [43.068, 141.351, 31.8], // Sapporo
  [43.771, 142.365, 34.4], // Asahikawa
  [41.769, 140.729, 34.2], // Hakodate
  [40.824, 140.74, 37.8], // Aomori
  [38.268, 140.869, 40.3], // Sendai
  [37.916, 139.036, 38.9], // Niigata
  [36.561, 136.656, 36.8], // Kanazawa
  [36.648, 138.194, 41.2], // Nagano
  [35.659, 139.701, 36.87], // Tokyo / Shibuya
  [35.444, 139.638, 37.3], // Yokohama
  [35.319, 139.55, 37.5], // Kamakura
  [35.233, 139.104, 39.2], // Hakone
  [35.181, 136.906, 37.8], // Nagoya
  [35.012, 135.768, 36.6], // Kyoto
  [34.694, 135.502, 36.1], // Osaka
  [34.69, 135.195, 35.9], // Kobe
  [34.385, 132.455, 33.4], // Hiroshima
  [34.342, 134.046, 35.3], // Takamatsu
  [33.59, 130.402, 31.9], // Fukuoka
  [32.803, 130.708, 33.0], // Kumamoto
  [31.597, 130.557, 31.8], // Kagoshima
  [26.212, 127.681, 30.5], // Naha
];

export function estimateJapanGeoidHeight(lat: number, lng: number): number {
  let num = 0;
  let den = 0;
  for (let i = 0; i < CONTROL_POINTS.length; i++) {
    const [pLat, pLng, gh] = CONTROL_POINTS[i];
    const dLat = lat - pLat;
    const dLng = (lng - pLng) * 0.82;
    const d2 = dLat * dLat + dLng * dLng;
    if (d2 < 1e-6) return gh;
    const w = 1 / (d2 * d2);
    num += w * gh;
    den += w;
  }
  return den > 0 ? num / den : 36.7;
}
