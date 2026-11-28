const C = require('../src/core.js');
const assert = require('assert');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n', e.message); process.exitCode = 1; } };

t('allocate sums exactly', () => {
  const r = C.allocate(10000, [1, 1, 1]);
  assert.strictEqual(r.reduce((a, b) => a + b), 10000);
  assert.deepStrictEqual(r, [3334, 3333, 3333]);
});

t('proportional items with tax+tip', () => {
  const ids = ['a', 'b', 'c'];
  const exp = { payerId: 'a', mode: 'items', total: 12000, items: [
    { name: 'steak', price: 5000, shares: ['a'] }, { name: 'pasta', price: 3000, shares: ['b'] }, { name: 'salad', price: 2000, shares: ['a', 'b', 'c'] }] };
  const r = C.computeExpense(exp, ids);
  const s = r.shares;
  assert.strictEqual(s.a + s.b + s.c, 12000);
  assert.strictEqual(s.a, Math.round((5000 + 2000 / 3) * 1.2));
  assert.deepStrictEqual(r.itemFinal, [6000, 3600, 2400]);
});

t('even split', () => {
  const r = C.computeExpense({ payerId: 'a', mode: 'even', total: 100, items: [] }, ['a', 'b', 'c']);
  assert.deepStrictEqual(Object.values(r.shares).sort(), [33, 33, 34]);
});

t('settle min transfers', () => {
  // a +50, b -50, c +30, d -30 => 2 transfers (greedy might do 3)
  const tr = C.settle({ a: 5000, b: -5000, c: 3000, d: -3000 });
  assert.strictEqual(tr.length, 2);
  const tr2 = C.settle({ a: 7000, b: -4000, c: -3000, d: 2000, e: -2000 });
  assert.strictEqual(tr2.length, 3);
  const bal = { a: 7000, b: -4000, c: -3000, d: 2000, e: -2000 };
  tr2.forEach((x) => { bal[x.from] += x.amount; bal[x.to] -= x.amount; });
  assert(Object.values(bal).every((v) => v === 0));
});

t('trip balances', () => {
  const trip = { members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], expenses: [
    { payerId: 'a', mode: 'even', total: 9000, items: [] }, { payerId: 'b', mode: 'even', total: 3000, items: [] }] };
  const { bal } = C.balances(trip);
  assert.deepStrictEqual(bal, { a: 5000, b: -1000, c: -4000 });
  assert.strictEqual(C.settle(bal).length, 2);
});

t('receipt US', () => {
  const r = C.parseReceiptText(`JOE'S DINER
Table 12  Server: Amy
2 Burger 25.98
Fries 4.50
Coke @2.50 2 5.00
Caesar Salad 11.00
Subtotal 46.48
Tax 4.42
Tip 8.00
TOTAL $58.90
VISA ****1234 58.90
Change 0.00`);
  assert.strictEqual(r.items.length, 4, JSON.stringify(r.items));
  assert.strictEqual(r.items[0].name, 'Burger');
  assert.strictEqual(r.subtotal, 4648);
  assert.strictEqual(r.total, 5890);
  assert.strictEqual(r.itemSum, 4648);
});

t('receipt CN', () => {
  const r = C.parseReceiptText(`海底捞火锅（三里屯店）
桌号: A12 人数: 4
菜品 数量 金额
牛肉面 1 25.00
宫保鸡丁 1 38.00
可乐 2 12.00
鸡翅 1 32.00
小计 107.00
服务费 10.70
优惠 -7.70
合计 110.00
微信支付 110.00`);
  assert.deepStrictEqual(r.items.map((i) => i.name), ['牛肉面', '宫保鸡丁', '可乐', '鸡翅']);
  assert.strictEqual(r.total, 11000);
});

t('cn numerals', () => {
  assert.strictEqual(C.cnToNum('二十五'), 25);
  assert.strictEqual(C.cnToNum('一百零八'), 108);
  assert.strictEqual(C.cnToNum('三十八点五'), 38.5);
  assert.strictEqual(C.normalizeCnNumbers('面二十五块'), '面25块');
  assert.strictEqual(C.normalizeCnNumbers('可乐十二块五'), '可乐12.5块');
});

const items = [{ name: '牛肉面', price: 2500 }, { name: '宫保鸡丁', price: 3800 }, { name: '可乐', price: 1200 }, { name: '鸡翅', price: 3200 }];
t('utterance CN', () => {
  const r = C.parseUtterance('我们有刘率、小王、小李和Amy。小王付的钱。小王吃了牛肉面和可乐，小李点了宫保鸡丁，鸡翅大家一起分', { members: [], items });
  console.log('     ', JSON.stringify(r));
  assert.deepStrictEqual(r.people, ['刘率', '小王', '小李', 'Amy']);
  assert.strictEqual(r.payer, '小王');
  const byItem = Object.fromEntries(r.assignments.map((a) => [a.itemName, a.people]));
  assert.deepStrictEqual(byItem['牛肉面'], ['小王']);
  assert.deepStrictEqual(byItem['可乐'], ['小王']);
  assert.deepStrictEqual(byItem['宫保鸡丁'], ['小李']);
  assert.deepStrictEqual(byItem['鸡翅'], ['*']);
});

t('utterance CN 2 (shared + me + member list)', () => {
  const r = C.parseUtterance('我和小李分了一份鸡翅，牛肉面是小王的，我买的单', { members: [{ id: '1', name: '刘率' }, { id: '2', name: '小王' }, { id: '3', name: '小李' }], me: '1', items });
  console.log('     ', JSON.stringify(r));
  assert.strictEqual(r.payer, '刘率');
  const byItem = Object.fromEntries(r.assignments.map((a) => [a.itemName, a.people]));
  assert.deepStrictEqual(byItem['鸡翅'], ['刘率', '小李']);
  assert.deepStrictEqual(byItem['牛肉面'], ['小王']);
});

t('utterance EN', () => {
  const its = [{ name: 'Burger', price: 2598 }, { name: 'Fries', price: 450 }, { name: 'Coke', price: 500 }, { name: 'Caesar Salad', price: 1100 }];
  const r = C.parseUtterance('Frank paid. Amy had the salad and a coke, Bob got the burger. Fries were shared by everyone', { members: [], items: its });
  console.log('     ', JSON.stringify(r));
  assert.strictEqual(r.payer, 'Frank');
  const byItem = Object.fromEntries(r.assignments.map((a) => [a.itemName, a.people]));
  assert.deepStrictEqual(byItem['Caesar Salad'], ['Amy']);
  assert.deepStrictEqual(byItem['Coke'], ['Amy']);
  assert.deepStrictEqual(byItem['Burger'], ['Bob']);
  assert.deepStrictEqual(byItem['Fries'], ['*']);
});

t('utterance voice-only with prices', () => {
  const r = C.parseUtterance('小王吃了牛肉面二十五块，小李吃了炒饭18元，小王付的', { members: [], items: [] });
  console.log('     ', JSON.stringify(r));
  assert.strictEqual(r.payer, '小王');
  assert.deepStrictEqual(r.newItems.map((x) => [x.name, x.price, x.people[0]]), [['牛肉面', 2500, '小王'], ['炒饭', 1800, '小李']]);
});

t('utterance even', () => {
  const r = C.parseUtterance('今天晚饭总共三百块，小李付的，我们四个平分', { members: [{ id: 'a', name: '小李' }], items: [] });
  assert.strictEqual(r.even, true);
  assert.strictEqual(r.total, 30000);
  assert.strictEqual(r.payer, '小李');
});

console.log(pass + ' passed');
t('balances use baseTotal+tip', () => {
  const trip = { members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], expenses: [{ payerId: 'a', mode: 'even', baseTotal: 9000, tip: 1000, items: [], participants: ['a', 'b'] }] };
  assert.deepStrictEqual(C.balances(trip).bal, { a: 5000, b: -5000 });
});
t('shared with trailing amount', () => {
  const r = C.parseUtterance('薯条大家一起分6块，小王吃了汉堡十五块', { members: [{ id: '1', name: '小王' }], items: [] });
  assert.deepStrictEqual(r.newItems.map((x) => [x.name, x.price, x.people.join()]), [['薯条', 600, '*'], ['汉堡', 1500, '小王']]);
});
console.log(pass + ' passed (incl. late tests)');
t('real KBBQ receipt (tesseract output with noise)', () => {
  const r = C.parseReceiptText(require('fs').readFileSync(__dirname + '/receipt_kbbq_tesseract.txt', 'utf8'));
  assert.deepStrictEqual(r.items.map((i) => [i.qty, i.price]), [[1, 3998], [1, 1999], [2, 6398], [1, 3899], [1, 3899], [1, 2798], [1, 850]]);
  assert.strictEqual(r.items[3].name, 'Topped with Seasoned Prime Boneless Short Ribs Pot Rice');
  assert.strictEqual(r.items[5].name, "Pot Rice Topped with Salted Pollack Roe(t' order)");
  assert.strictEqual(r.items[6].name, 'Mango Matcha Duo');
  assert.ok(r.items[0].detail.includes('Multi Grain Pot Rice'));
  assert.strictEqual(r.itemSum, 23841); assert.strictEqual(r.total, 26611);
  const shares = C.allocate(r.total, r.items.map((i) => i.price));
  assert.strictEqual(shares.reduce((a, b) => a + b), 26611);
});
t('clean ML Kit-style receipt with gap and fee after gap', () => {
  const r = C.parseReceiptText('1 Burger $15.00\nNo onion\n2 Fries $8.00\n1 Coke $3.00\n\nService Charge $2.60\nKitchen Appreciation $1.30\nSubtotal $29.90\nTax $2.70\nTotal $32.60');
  assert.deepStrictEqual(r.items.map((i) => [i.name, i.qty, i.price, i.detail]), [['Burger', 1, 1500, 'No onion'], ['Fries', 2, 800, ''], ['Coke', 1, 300, '']]);
  assert.strictEqual(r.total, 3260);
});
console.log(pass + ' passed (final)');
