const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const B = process.env.BASE || 'http://127.0.0.1:8799';
(async () => {
  const br = await chromium.launch();
  const phone = async (name) => { const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('[' + name + ' ERR]', e.message)); return p; };
  const shot = (p, n) => p.screenshot({ path: __dirname + '/shots/' + n + '.png', fullPage: true });
  const host = await phone('host');
  await host.goto(B + '/');
  await host.click('[data-act=quick]');
  await host.click('[data-act=pasteReceipt]');
  await host.fill('#rt', '牛肉面 25.00\n宫保鸡丁 38.00\n可乐 2 12.00\n鸡翅 32.00\n小计 107.00\n服务费 10.70\n合计 117.70');
  await host.click('.modal [data-m=yes]');
  await host.click('[data-act=shareOnline]');
  await host.fill('.modal #pb', '刘率'); await host.click('.modal [data-m=yes]');     // ensureMe prompt
  await host.waitForSelector('.modal #hc');
  await host.click('.modal [data-m=plus]');  // 3 people
  await host.fill('.modal #pi', 'Venmo @frank');
  await host.click('.modal [data-m=yes]');
  await host.waitForSelector('.qr svg');
  const code = (await host.textContent('header h1')).split('·')[1].trim();
  console.log('code', code);
  await host.waitForTimeout(500);
  await shot(host, 'o1-host-empty');

  const a = await phone('小王'); await a.goto(B + '/j/' + code);
  await a.waitForSelector('#jname'); await a.fill('#jname', '小王');
  await a.check('[data-jitem]:near(:text("牛肉面"))').catch(() => {});
  const ids = await a.$$eval('[data-jitem]', (els) => els.map((e) => e.dataset.jitem));
  await a.locator('[data-jitem]').nth(0).check(); await a.locator('[data-jitem]').nth(2).check(); // 牛肉面 可乐
  await a.waitForTimeout(800);
  await shot(a, 'o2-friend-picking');
  console.log('小王 in-progress amount:', await a.textContent('.card .big.money'));
  await a.click('[data-act=jDone]'); await a.waitForTimeout(400);

  const b = await phone('小李'); await b.goto(B + '/j/' + code);
  await b.waitForSelector('#jname'); await b.fill('#jname', '小王');
  await b.locator('[data-jitem]').nth(1).check(); await b.locator('[data-jitem]').nth(3).check(); // 宫保鸡丁 鸡翅
  await b.click('[data-act=jDone]'); await b.waitForTimeout(500);
  console.log('dupe name msg:', await b.textContent('.warn').catch(() => 'none'));
  await b.fill('#jname', '小李'); await b.click('[data-act=jDone]'); await b.waitForTimeout(500);

  // a 4th person should be rejected (headcount 3)
  const c = await phone('extra'); await c.goto(B + '/j/' + code); await c.waitForSelector('#jname'); await c.fill('#jname', 'Extra'); await c.click('[data-act=jDone]'); await c.click('.modal [data-m=yes]').catch(() => {}); await c.waitForTimeout(400);
  console.log('extra msg:', await c.textContent('.warn').catch(() => 'none'));

  await host.waitForTimeout(600);
  console.log('host counter before host picks:', await host.textContent('.big'));
  await host.click('[data-act=hostPick]');
  await host.locator('.modal #pk input').nth(3).check(); // 鸡翅 shared with 小李
  await host.click('.modal [data-m=yes]'); await host.waitForTimeout(600);
  console.log('host counter after:', await host.textContent('.big'));
  await shot(host, 'o3-host-full');
  await a.waitForTimeout(600);
  console.log('小王 sees:', (await a.textContent('#app')).replace(/\s+/g, ' ').slice(0, 260));
  await shot(a, 'o4-friend-done');

  await host.click('[data-act=lock]'); await host.waitForTimeout(300);
  await host.click('[data-act=syncBack]'); await host.waitForTimeout(400);
  console.log('HOST CALC:', await host.textContent('#calc'));
  await br.close();
})();
