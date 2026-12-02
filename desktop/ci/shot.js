const { _electron: electron } = require('playwright-core');
const fs = require('fs');
(async () => {
  fs.mkdirSync('artifacts', { recursive: true });
  const app = await electron.launch({ args: ['.'], cwd: __dirname + '/..' });
  const page = await app.firstWindow();
  await page.waitForLoadState('load');
  await page.waitForTimeout(5000);
  const info = { url: page.url(), title: await page.title(), platform: process.platform, electron: process.versions.electron };
  fs.writeFileSync('artifacts/info.json', JSON.stringify(info, null, 2));
  await page.screenshot({ path: 'artifacts/aura-window.png' });
  console.log(info);
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
