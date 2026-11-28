const { chromium } = require('/opt/npm-tools/node_modules/playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto('file://' + __dirname + '/../web/index.html');
  const shot = (n) => p.screenshot({ path: __dirname + '/shots/' + n + '.png', fullPage: true });
  // settings: my name
  await p.click('[data-act=settings]'); await p.fill('[data-sbind=myName]', '刘率'); await p.click('[data-act=back]');
  // quick bill
  await p.click('[data-act=quick]');
  await p.click('[data-act=pasteReceipt]');
  await p.fill('#rt', '海底捞\n牛肉面 1 25.00\n宫保鸡丁 1 38.00\n可乐 2 12.00\n鸡翅 1 32.00\n小计 107.00\n服务费 10.70\n合计 117.70\n微信支付 117.70');
  await p.click('.modal [data-m=yes]');
  await p.fill('#nlText', '我、小王、小李三个人，小王付的钱。小王吃了牛肉面和可乐，小李点了宫保鸡丁，我和小李分了鸡翅');
  await p.click('[data-act=parseNL]');
  await shot('1-parse');
  await p.click('[data-act=applyNL]');
  await shot('2-applied');
  const calc = await p.textContent('#calc'); console.log('CALC:', calc);
  await p.click('[data-act=saveExp]');
  // second expense: even split, I paid 90
  await p.click('[data-act=newExp]');
  await p.fill('[data-bind=title]', '打车');
  await p.click('[data-act=mode][data-v=even]');
  await p.fill('[data-bind=baseTotal]', '90');
  await p.click('[data-act=saveExp]');
  // third: voice-only with prices, 小李 paid
  await p.click('[data-act=newExp]');
  await p.fill('#nlText', '小李付的，小王吃了汉堡十五块，我吃了沙拉12块，薯条大家一起分6块');
  await p.click('[data-act=parseNL]'); await p.click('[data-act=applyNL]');
  console.log('CALC3:', await p.textContent('#calc'));
  await p.click('[data-act=saveExp]');
  await shot('3-trip');
  await p.click('[data-act=settle]');
  await shot('4-settle');
  console.log('SETTLE:', await p.inputValue('#settleText'));
  // reload persists
  await p.reload(); console.log('trips after reload:', await p.locator('[data-act=openTrip]').count());
  console.log('ERRORS:', errs);
  await b.close();
})();
