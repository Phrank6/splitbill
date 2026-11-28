const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs');
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('file://' + __dirname + '/../web/index.html');
  await p.click('[data-act=settings]'); await p.fill('[data-sbind=myName]', 'Frank'); await p.click('[data-act=currency][data-v="$"]'); await p.click('[data-act=back]');
  await p.click('[data-act=newTrip]'); await p.fill('#tn', 'KBBQ'); await p.fill('#tm', 'Frank Amy Bob Cathy Dan'); await p.click('.modal [data-m=yes]');
  await p.click('[data-act=newExp]');
  await p.click('[data-act=pasteReceipt]'); await p.fill('#rt', fs.readFileSync(__dirname + '/receipt_kbbq_tesseract.txt', 'utf8')); await p.click('.modal [data-m=yes]');
  await p.screenshot({ path: __dirname + '/shots/m1-cards.png', fullPage: true });
  // drag Amy onto card 0, Bob onto card 0 (shared)
  const drag = async (name, i) => {
    await p.locator(`[data-drop="${i}"]`).scrollIntoViewIfNeeded(); await p.evaluate(() => scrollBy(0, -160));
    const c = await p.locator(`[data-drag]:has-text("${name}")`).boundingBox(); const t = await p.locator(`[data-drop="${i}"]`).boundingBox();
    await p.mouse.move(c.x + c.width / 2, c.y + c.height / 2); await p.mouse.down();
    await p.mouse.move(c.x + 30, c.y + 30, { steps: 4 }); await p.mouse.move(t.x + t.width / 2, t.y + 20, { steps: 8 }); await p.mouse.up();
  };
  await drag('Amy', 0); console.log('after Amy drag:', await p.textContent('[data-split="0"]')); await drag('Bob', 0); console.log('after Bob:', await p.textContent('[data-split="0"]'));
  // paint mode: tap Cathy then tap cards 1 and 6
  await p.click('[data-drag]:has-text("Cathy")');
  console.log('paint hint:', await p.textContent('.pbar .mute'));
  await p.locator('[data-drop="1"] .idetail').click(); await p.locator('[data-drop="6"] .idetail').click();
  await p.click('[data-drag]:has-text("Cathy")');
  // chips: Dan + Frank on card 3
  await p.click('[data-drop="3"] [data-act=itemWho]:has-text("Dan")'); await p.click('[data-drop="3"] [data-act=itemWho]:has-text("Frank")');
  // weights on card 0: Amy 2, Bob 1
  await p.click('[data-drop="0"] [data-act=itemWeights]'); await p.click('.modal [data-w="0"][data-d="1"]'); await p.click('.modal [data-m=yes]');
  // split the x2 galbi
  await p.click('[data-drop="2"] [data-act=itemSplitQty]');
  console.log('cards:', await p.locator('[data-drop]').count());
  for (let i = 0; i < 4; i++) console.log(i, (await p.textContent(`[data-split="${i}"]`)));
  await p.screenshot({ path: __dirname + '/shots/m2-assigned.png', fullPage: true });
  console.log('CALC', (await p.textContent('#calc')).replace(/\s+/g, ' '));
  console.log('grand', await p.textContent('#grand'), 'errors', errs);
  await br.close();
})();
