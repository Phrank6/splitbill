const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const B = 'http://127.0.0.1:8799';
(async () => {
  const br = await chromium.launch(); const p = await (await br.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })).newPage();
  p.on('pageerror', (e) => console.log('ERR', e.message));
  await p.goto(B + '/');
  await p.click('[data-act=newTrip]'); await p.fill('#tn', '周末'); await p.fill('#tm', '刘率, Amy, Bob'); await p.click('.modal [data-m=yes]');
  await p.click('[data-act=member] >> text=刘率'); await p.click('.modal [data-m=me]');
  await p.click('[data-act=newExp]');
  await p.click('[data-act=pasteReceipt]'); await p.fill('#rt', 'Burger 15.00\nSalad 12.00\nFries 6.00\nTotal 36.30'); await p.click('.modal [data-m=yes]');
  await p.click('[data-act=itemView][data-v=person]');
  // person-first: Amy -> Salad + Fries ; Bob -> Burger + Fries
  await p.click('[data-act=pickFor] >> text=Amy'); await p.locator('.modal #pk input').nth(1).check(); await p.locator('.modal #pk input').nth(2).check(); await p.click('.modal [data-m=yes]');
  await p.click('[data-act=pickFor] >> text=Bob'); await p.locator('.modal #pk input').nth(0).check(); await p.locator('.modal #pk input').nth(2).check();
  await p.screenshot({ path: __dirname + '/shots/p1-picker.png' });
  await p.click('.modal [data-m=yes]');
  await p.screenshot({ path: __dirname + '/shots/p2-person-view.png', fullPage: true });
  console.log('PERSON CALC:', await p.textContent('#calc'));
  // even mode online: 4 people, 100
  await p.click('[data-act=mode][data-v=even]'); await p.fill('[data-bind=baseTotal]', '100'); await p.fill('[data-bind=tip]', '');
  await p.click('[data-act=shareOnline]'); await p.click('.modal [data-m=plus]'); await p.click('.modal [data-m=plus]'); await p.click('.modal [data-m=yes]');
  await p.waitForSelector('.qr svg'); await p.waitForTimeout(500);
  console.log('EVEN HOST:', (await p.textContent('#app')).replace(/\s+/g, ' ').match(/已完成.*?付款[^每]*每人 ¥[\d.]+/)[0]);
  await br.close();
})();
