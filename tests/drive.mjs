import { zipSync, strToU8 } from 'fflate';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const base = readFileSync('dist/index.html', 'utf8').match(/src="([^"]*?)assets\/index-/)?.[1] || '/';
const app = await preview({
  base: base === './' ? '/' : base,
  preview: { host: '127.0.0.1', port: 4195, strictPort: true },
});
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: ['--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (err) => {
    errors.push(err.message);
    console.error(err.message);
  });
  let messages = 0;
  page.on('console', (m) => {
    if (m.type() === 'error' && /THREE\.GLTFLoader|DRACOLoader|RuntimeError/.test(m.text()))
      errors.push(m.text().slice(0, 90));
    if (++messages > 25) return;
    if (m.type() === 'error' && !m.text().includes('Failed to load resource'))
      console.error(m.text().slice(0, 180));
  });
  let worker = false;
  let routingWorker = false;
  const routeFiles = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/valhalla|project-osrm|overpass/.test(url.hostname)) errors.push(url.hostname);
    if (url.pathname.includes('/routing/')) routeFiles.push(url.pathname);
  });
  page.on('worker', (w) => {
    if (w.url().includes('routing.worker')) routingWorker = true;
    if (w.url().includes('buildings.worker')) worker = true;
  });
  await page.goto('http://127.0.0.1:4195' + (base === './' ? '/' : base));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const launch = button('ナビ付きでここからドライブ開始');
  await launch.waitFor({ timeout: 25000 });
  assert(routingWorker);
  assert(routeFiles.includes((base === './' ? '/' : base) + 'routing/tokyo.json.gz'));
  await button('高速優先').click();
  await page.getByText('高速利用', { exact: true }).waitFor({ timeout: 10000 });
  await button('一般道優先').click();
  await page.getByText('高速利用', { exact: true }).waitFor({ state: 'hidden' });
  await launch.click();
  await button('自動運転').waitFor({ timeout: 30000 });
  console.log('drive started', (await page.locator('body').innerText()).slice(0, 440));
  await button('画質 標準').click();
  await button('画質 軽量').waitFor();
  await page.keyboard.press('p');
  await button('1x').waitFor();
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector('[title="推定制限速度"]')?.nextElementSibling?.firstElementChild
          ?.textContent,
      ) > 0,
  );
  console.log('vehicle accelerated');
  await page.keyboard.down('Space');
  await button('1x').waitFor({ state: 'hidden' });
  await page.keyboard.up('Space');
  await page.getByRole('button', { name: /PLATEAU \(/ }).waitFor({ timeout: 25000 });
  console.log('PLATEAU tile visible');
  await page.getByRole('button', { name: /PLATEAU \(/ }).click();
  await button('PLATEAU').waitFor();
  await button('PLATEAU').click();
  await page.getByRole('button', { name: /PLATEAU \(/ }).waitFor();
  let entityCount = 0;
  await page.route('https://tiles.mapillary.com/**', (route) =>
    route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } }),
  );
  await page.route('https://graph.mapillary.com/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/images')
      return route.fulfill({
        json: { data: [{ id: '100', geometry: { coordinates: [139.7014, 35.6586] } }] },
      });
    entityCount++;
    if (entityCount === 1)
      return route.fulfill({
        status: 429,
        headers: { 'Retry-After': '2', 'Access-Control-Expose-Headers': 'Retry-After' },
      });
    return route.fulfill({
      json: { thumb_1024_url: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=' },
    });
  });
  await button('実写').click();
  const key = page.locator('input[type=password]');
  if (!(await key.count())) await page.getByTitle('Mapillaryトークン設定').click();
  await key.fill('invalid');
  assert(await button('保存して接続テスト').isDisabled());
  await key.fill('MLY|test|example');
  await button('保存して接続テスト').click();
  await page.getByText('Mapillary の利用制限により取得を一時停止中です').waitFor({ timeout: 10000 });
  await page.getByAltText('Mapillary 実写ストリートビュー').waitFor({ timeout: 12000 });
  assert.equal(entityCount, 2);
  console.log('Mapillary simulated HTTP 429 and recovery passed');
  await page.getByTitle('閉じる', { exact: true }).first().click();
  await button('地図・ナビ').click();
  const setDestination = async (coords) => {
    const input = page.getByPlaceholder('目的地を検索、または地図をクリック');
    await input.fill(coords);
    await input.press('Enter');
    await page.getByRole('button', { name: /指定座標/ }).click();
  };
  await setDestination('35.7001,139.7');
  await page.getByText(/簡易ナビ · 地図から推定/).waitFor({ timeout: 30000 });
  assert(await launch.isEnabled());
  await setDestination('43.0554,141.3534');
  await page.getByText(/道路データの読込範囲を超えます/).waitFor();
  console.log('Vector route and distance limit passed');
  await button('ルートインポート').click();
  routingWorker = false;
  const input = page.locator('input[type=file]');
  const loadFile = (name, body) =>
    input.setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(body) });
  const startImport = button('このルートでドライブ開始');
  const sample = page.getByRole('link', { name: /サンプルGPX/ });
  const download = page.waitForEvent('download');
  await sample.click();
  await input.setInputFiles({
    name: 'sample.gpx',
    mimeType: 'application/gpx+xml',
    buffer: readFileSync(await (await download).path()),
  });
  await startImport.waitFor();
  await page.getByText(/軌跡 268点/).waitFor({ timeout: 5000 });
  await button('ファイルを解除').click();
  const kml =
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>試走</name><LineString><coordinates>139.70063,35.65832,0 139.70062,35.65813,0 139.70059,35.65806,0</coordinates></LineString></Placemark></kml>';
  await loadFile('test.kml', kml);
  await startImport.waitFor({ timeout: 5000 });
  await loadFile('test.kmz', zipSync({ 'doc.kml': strToU8(kml) }));
  await page.getByText('test.kmz', { exact: true }).waitFor();
  await startImport.waitFor({ timeout: 5000 });
  await loadFile('invalid.gpx', '<gpx><trk>');
  await page.getByRole('alert').waitFor();
  assert.equal(await startImport.count(), 0);
  const drop = page.locator('button').filter({ hasText: 'ここにドロップ' });
  const dt = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(
        [
          JSON.stringify({
            type: 'LineString',
            coordinates: [
              [139.70063, 35.65832],
              [139.70059, 35.65806],
            ],
          }),
        ],
        'drop.geojson',
      ),
    );
    return transfer;
  });
  await drop.dispatchEvent('drop', { dataTransfer: dt });
  await page.getByText('drop.geojson', { exact: true }).waitFor();
  await startImport.waitFor();
  await loadFile(
    '渋谷.gpx',
    '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>渋谷</name><trkseg><trkpt lat="35.66" lon="139.70"/><trkpt lat="35.66" lon="139.701"/></trkseg><trkseg><trkpt lat="35.658317" lon="139.7006258"/><trkpt lat="35.6581267" lon="139.7006154"/><trkpt lat="35.6580558" lon="139.7005925"/><trkpt lat="35.657981" lon="139.7005837"/><trkpt lat="35.6579081" lon="139.7006041"/></trkseg></trk></gpx>',
  );
  await page.getByRole('combobox').selectOption('1');
  const reversed = page.getByLabel('逆方向に走行');
  await reversed.check();
  await page
    .getByText(/S 始点.*35\.65791/)
    .last()
    .waitFor({ timeout: 5000 });
  await reversed.uncheck();
  await startImport.click();
  await page.getByTitle('読み込んだルートへ復帰 (R)').waitFor();
  await page.keyboard.press('p');
  await button('1x').waitFor();
  await page.keyboard.press('r');
  await page.getByText('読み込んだルートに復帰しました', { exact: true }).waitFor({ timeout: 10000 });
  await button('地図・ナビ').click();
  await startImport.waitFor();
  assert.equal(routingWorker, false);
  console.log('KML, KMZ, GeoJSON drop, invalid file, GPX segments, reverse, drive and return passed');
  await button('かんたんナビ').click();
  await button('クリア').click();
  assert(await button('目的地を指定してください').isDisabled());
  await button('フリードライブ').click();
  assert.equal(await page.getByPlaceholder('目的地を検索、または地図をクリック').count(), 0);
  await button('この場所からフリードライブ開始').click();
  await button('地図・ナビ').waitFor();
  assert(worker, 'building worker did not start');
  assert.deepEqual(errors, []);
  console.log(
    'PASS: navigation, quality, manual takeover, token validation, free drive, building worker',
  );
} catch (err) {
  const page = browser?.contexts()[0]?.pages()[0];
  console.error((await page?.locator('body').innerText())?.slice(-750));
  throw err;
} finally {
  await browser?.close();
  app.httpServer.close();
}
