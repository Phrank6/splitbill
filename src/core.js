/* SplitBill core logic — pure functions, no DOM. All money is integer cents. */
(function (root) {
  'use strict';

  // ---------- money helpers ----------
  const toCents = (v) => {
    if (v === null || v === undefined || v === '') return 0;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^\d.\-]/g, ''));
    return isFinite(n) ? Math.round(n * 100) : 0;
  };
  const fmt = (c, sym) => {
    const s = (sym === undefined ? '¥' : sym);
    const neg = c < 0;
    const a = Math.abs(c);
    return (neg ? '-' : '') + s + Math.floor(a / 100).toLocaleString('en-US') + '.' + String(a % 100).padStart(2, '0');
  };

  // Split `total` cents proportionally to `weights` with largest-remainder so parts sum exactly to total.
  function allocate(total, weights) {
    const n = weights.length;
    if (!n) return [];
    let wsum = weights.reduce((a, b) => a + b, 0);
    if (wsum <= 0) { weights = weights.map(() => 1); wsum = n; }
    const raw = weights.map((w) => (total * w) / wsum);
    const base = raw.map((x) => Math.floor(x));
    let rem = total - base.reduce((a, b) => a + b, 0);
    const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let k = 0; rem > 0; k = (k + 1) % n, rem--) base[order[k][1]]++;
    for (let k = 0; rem < 0; k = (k + 1) % n, rem++) base[order[n - 1 - k][1]]--;
    return base;
  }

  // ---------- expense computation ----------
  // expense: {payerId, mode:'items'|'even', total, items:[{name, price, shares:[ids]}], participants:[ids]}
  // returns {shares:{id:cents}, itemFinal:[cents], itemSum, factor, unassigned:[idx]}
  function computeExpense(exp, memberIds) {
    const parts = (exp.participants && exp.participants.length ? exp.participants : memberIds).filter((id) => memberIds.includes(id));
    const items = exp.items || [];
    const itemSum = items.reduce((a, it) => a + (it.price || 0), 0);
    const total = exp.total != null && exp.total !== '' ? exp.total : (exp.baseTotal != null ? exp.baseTotal : itemSum) + (exp.tip || 0);
    const shares = {};
    memberIds.forEach((id) => (shares[id] = 0));
    const res = { shares, itemFinal: [], itemSum, total, factor: itemSum ? total / itemSum : 1, unassigned: [] };
    if (!parts.length) return res;

    if (exp.mode === 'even' || !items.length || itemSum === 0) {
      allocate(total, parts.map(() => 1)).forEach((c, i) => (shares[parts[i]] += c));
      res.itemFinal = allocate(total, items.map((it) => it.price || 0));
      return res;
    }
    // Per-person raw consumption (fractional cents ok), then scale to total.
    const raw = {};
    parts.forEach((id) => (raw[id] = 0));
    items.forEach((it, idx) => {
      let who = (it.shares || []).filter((id) => parts.includes(id));
      if (!who.length) { res.unassigned.push(idx); who = parts; }
      const w = it.weights && it.weights.length === who.length ? it.weights : who.map(() => 1);
      const ws = w.reduce((a, b) => a + b, 0) || 1;
      who.forEach((id, k) => (raw[id] += ((it.price || 0) * w[k]) / ws));
    });
    allocate(total, parts.map((id) => raw[id])).forEach((c, i) => (shares[parts[i]] += c));
    res.itemFinal = allocate(total, items.map((it) => it.price || 0));
    return res;
  }

  // Net balance per member: positive = should receive, negative = should pay.
  function balances(trip) {
    const ids = trip.members.map((m) => m.id);
    const bal = {}, paid = {}, consumed = {};
    ids.forEach((id) => { bal[id] = 0; paid[id] = 0; consumed[id] = 0; });
    (trip.expenses || []).forEach((e) => {
      if (!ids.includes(e.payerId)) return;
      const r = computeExpense(e, ids);
      const tot = Object.values(r.shares).reduce((a, b) => a + b, 0);
      bal[e.payerId] += tot; paid[e.payerId] += tot;
      ids.forEach((id) => { bal[id] -= r.shares[id]; consumed[id] += r.shares[id]; });
    });
    return { bal, paid, consumed };
  }

  // Greedy settle of a zero-sum set: [{id, amt}] -> transfers
  function greedySettle(list) {
    const cred = list.filter((x) => x.amt > 0).map((x) => ({ ...x }));
    const debt = list.filter((x) => x.amt < 0).map((x) => ({ id: x.id, amt: -x.amt }));
    const out = [];
    while (cred.length && debt.length) {
      cred.sort((a, b) => b.amt - a.amt); debt.sort((a, b) => b.amt - a.amt);
      const c = cred[0], d = debt[0], x = Math.min(c.amt, d.amt);
      out.push({ from: d.id, to: c.id, amount: x });
      c.amt -= x; d.amt -= x;
      if (!c.amt) cred.shift();
      if (!d.amt) debt.shift();
    }
    return out;
  }

  // Minimum number of transfers: maximise the number of zero-sum groups (exact for <=16 people), greedy inside each group.
  function settle(bal) {
    const list = Object.keys(bal).map((id) => ({ id, amt: bal[id] })).filter((x) => x.amt !== 0);
    const n = list.length;
    if (!n) return [];
    if (n > 16) return greedySettle(list);
    const N = 1 << n, sum = new Array(N).fill(0), dp = new Array(N).fill(0), pick = new Array(N).fill(-1);
    for (let m = 1; m < N; m++) { const i = 31 - Math.clz32(m & -m); sum[m] = sum[m & (m - 1)] + list[i].amt; }
    for (let m = 1; m < N; m++) {
      let best = -1, bi = -1;
      for (let i = 0; i < n; i++) if (m & (1 << i)) { const v = dp[m ^ (1 << i)]; if (v > best) { best = v; bi = i; } }
      dp[m] = best + (sum[m] === 0 ? 1 : 0); pick[m] = bi;
    }
    const groups = []; let m = N - 1, cur = [];
    while (m) { const i = pick[m]; cur.push(list[i]); m ^= 1 << i; if (sum[m] === 0) { groups.push(cur); cur = []; } }
    if (cur.length) groups.push(cur);
    return groups.flatMap(greedySettle);
  }

  // ---------- Chinese numerals ----------
  const CN_D = { 零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 贰: 2, 三: 3, 叁: 3, 四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9 };
  const CN_U = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000, 万: 10000 };
  function cnToNum(s) {
    if (!s) return NaN;
    let [ip, fp] = s.split('点');
    let total = 0, sec = 0, num = 0, any = false;
    for (const ch of ip) {
      if (ch in CN_D) { num = CN_D[ch]; any = true; }
      else if (ch === '万') { sec = (sec + num) * 10000; total += sec; sec = 0; num = 0; any = true; }
      else if (ch in CN_U) { sec += (num || 1) * CN_U[ch]; num = 0; any = true; }
      else return NaN;
    }
    let v = total + sec + num;
    if (fp) { let f = ''; for (const ch of fp) { if (!(ch in CN_D)) return NaN; f += CN_D[ch]; } v = parseFloat(v + '.' + f); }
    return any ? v : NaN;
  }
  // Replace Chinese-numeral amounts like 二十五块 / 三十八元五 with digits
  function normalizeCnNumbers(t) {
    return t.replace(/([零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟点]+)(?=\s*(块|元|刀|美元|美金|镑|欧))/g, (m) => {
      const v = cnToNum(m); return isNaN(v) ? m : String(v);
    }).replace(/(\d+)\s*(块|元)\s*([一二三四五六七八九\d])(?![\d一二三四五六七八九十百千万]*\s*(块|元|个|份|碗|杯|瓶))/g, (m, a, u, b) => {
      const d = /\d/.test(b) ? b : CN_D[b]; return a + '.' + d + u; // 十二块五 -> 12.5块
    });
  }

  // ---------- receipt OCR text parser ----------
  const KW = {
    subtotal: /sub\s*-?\s*total|小\s*计|菜品金额|商品金额|消费小计/i,
    total: /(grand\s*)?total|amount\s*due|balance\s*due|amount\s*paid|合\s*计|总\s*计|总\s*额|应\s*付|实\s*付|应\s*收|实\s*收|消费金额|结账金额|账单金额/i,
    tax: /\btax\b|\bhst\b|\bgst\b|\bvat\b|税/i,
    tip: /\btip\b|gratuity|service\s*(charge|fee)?|服务费|小费|茶位|餐位费/i,
    discount: /discount|coupon|promo|savings|\boff\b|优惠|折扣|减免|抵扣|会员价|满减/i,
    ignore: /change|cash|visa|master\s*card|amex|discover|debit|credit|card|auth|approval|tender|payment|paid\s*by|找\s*零|现\s*金|支付宝|微信|刷卡|银行卡|收银|单号|桌号|台号|人数|电话|tel|phone|date|time|日期|时间|发票|订单|order\s*#|check\s*#|table|server|guest|欢迎|谢谢|thank/i,
  };
  const PRICE_RE = /(-?)\s*[$¥￥€£]?\s*(\d{1,6}(?:[.,]\d{1,2}))\s*[A-Za-z]{0,2}\s*$/;
  const INT_PRICE_RE = /(-?)\s*[$¥￥€£]\s*(\d{1,6})\s*$|\s(\d{1,5})\s*(元|块)?\s*$/;

  // Money token anchored at the right side of a line. Tolerates OCR noise like "$63 98", "$38 .99", "- $18.82".
  const MONEY_G = /(-\s*)?([$¥￥€£])\s*(\d{1,6})(?:\s*[.,·]\s*|\s+)(\d{2})(?!\d)|(-\s*)?([$¥￥€£])\s*(\d{1,6})(?![\d.,])/g;
  const QTY_HEAD = /^\s*([1-9]\d?|[|lI!])\s+(?=[A-Za-z一-龥(（"'])/;

  function findMoney(line, dollarMode) {
    let m, last = null;
    MONEY_G.lastIndex = 0;
    while ((m = MONEY_G.exec(line))) {
      if (m[3] !== undefined) last = { index: m.index, end: MONEY_G.lastIndex, neg: !!m[1], cents: parseInt(m[3], 10) * 100 + parseInt(m[4], 10) };
      else last = { index: m.index, end: MONEY_G.lastIndex, neg: !!m[5], cents: parseInt(m[7], 10) * 100 };
    }
    if (last) {
      // anything after the price must be junk (OCR noise), not more words
      const tail = line.slice(last.end);
      if (!/[A-Za-z一-龥]{3,}/.test(tail)) return { head: line.slice(0, last.index), cents: last.cents * (last.neg ? -1 : 1) };
    }
    if (dollarMode) {
      const d = line.match(/(-?)\s*(\d{1,6}[.,]\d{2})\s*\W{0,4}$/);
      if (d && /[A-Za-z]{2,}/.test(line.slice(0, d.index))) return { head: line.slice(0, d.index), cents: Math.round(parseFloat(d[2].replace(',', '.')) * 100) * (d[1] ? -1 : 1) };
      return null;
    }
    const pm = line.match(PRICE_RE);
    if (pm) return { head: line.slice(0, pm.index), cents: Math.round(parseFloat(pm[2].replace(',', '.')) * 100) * (pm[1] || /^\s*-/.test(line.slice(pm.index)) ? -1 : 1) };
    const mi = line.match(INT_PRICE_RE);
    if (mi && /[一-龥a-zA-Z]{2,}/.test(line.slice(0, mi.index))) return { head: line.slice(0, mi.index), cents: parseFloat(mi[2] || mi[3]) * 100 * (mi[1] ? -1 : 1) };
    return null;
  }
  const cleanText = (t) => String(t).split(/\s{4,}/)[0].replace(/[™®”“"‘’]+/g, (c) => (c === '’' || c === '‘' ? "'" : '')).replace(/[\s|\\_=~^*—–\-:;,.]+$/, '').replace(/^[\s|\\_=~^*—–\-:;,.]+/, '').replace(/\s+/g, ' ').trim();

  // Rules (per receipt layout):
  //  - a line whose right side has a price is a priced line; the text on the same line (left) is the item name
  //  - a leading number on that line is the quantity
  //  - lines without price under an item are its details/modifiers
  //  - a "qty + name" line with no price followed by a line with price = multi-line name
  //  - on receipts that use quantities, a priced line WITHOUT quantity right under an item is an add-on of that item
  //  - after a blank gap / subtotal / negative adjustment, lines are not items: they are discounts, fees, tax, tip, totals
  //    which get distributed proportionally to item prices
  function parseReceiptText(text) {
    const rawLines = String(text || '').split(/\r?\n/).map((l) => l.replace(/[•·]+/g, ' ').replace(/\t/g, '    ').replace(/\s+$/, ''));
    const probes = rawLines.map((l) => ({ l, dm: (l.match(/[$]\s*\d/) || []).length }));
    const pricedDollar = probes.filter((x) => x.dm).length;
    const dollarMode = pricedDollar >= 3;
    const priced = rawLines.map((l) => (l.trim() ? findMoney(l, dollarMode) : null));
    const qtyMode = priced.filter((p, i) => p && QTY_HEAD.test(rawLines[i])).length >= 2;

    const items = [];
    const found = { subtotal: null, preDiscount: null, total: null, tax: 0, tip: 0, discount: 0, fees: 0 };
    const totals = [];
    let cur = null, pending = null, closed = false, gap = false;
    const qtyOf = (h) => { const m = h.match(QTY_HEAD); if (!m) return null; return { qty: /\d/.test(m[1]) ? parseInt(m[1], 10) : 1, rest: h.slice(m[0].length) }; };
    const pushItem = (name, cents, qty, detail) => {
      name = cleanText(name).replace(/@\s*[$¥]?\d+([.,]\d+)?/, '').trim();
      // CN style "牛肉面 1 25.00": trailing integer is quantity
      const tq = name.match(/\s+[xX×*]?(\d{1,2})$/);
      if (tq && /[一-龥a-zA-Z]/.test(name.slice(0, tq.index))) { if (!qty) qty = parseInt(tq[1], 10); name = name.slice(0, tq.index).trim(); }
      name = name.replace(/\s+\d+(\.\d+)?$/, '').replace(/^\s*\d{1,2}\s*[xX×*]\s*/, '').replace(/^[\-*#.\s]+/, '').replace(/[$¥￥€£:：]+$/, '').trim();
      if (!name || !/[一-龥a-zA-Z]/.test(name)) return null;
      if (name.length > 80) name = name.slice(0, 80);
      cur = { name, price: cents, qty: qty || 1, detail: detail || [] };
      items.push(cur);
      return cur;
    };

    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i];
      if (!raw.trim()) { if (items.length) gap = true; continue; }
      const p = priced[i];
      const head = p ? p.head : raw;
      const low = head.toLowerCase();
      if (p) {
        const cents = p.cents;
        if (/pre[\s-]*discount|before\s*discount|折前|原价合计/i.test(low)) { found.preDiscount = Math.abs(cents); closed = true; continue; }
        if (KW.subtotal.test(low)) { found.subtotal = cents; closed = true; continue; }
        if (KW.tax.test(low) && !KW.total.test(low)) { found.tax += cents; closed = true; continue; }
        if (KW.tip.test(low) && !KW.total.test(low)) { found.tip += cents; closed = true; continue; }
        if (KW.total.test(low)) {
          if (/discount|优惠|折扣/i.test(low)) { closed = true; continue; } // "Discount Total" repeats the discount lines
          totals.push(cents); closed = true; continue;
        }
        if (closed) continue;
        if (cents < 0 || KW.discount.test(low)) { found.discount -= Math.abs(cents); if (cents < 0 && !QTY_HEAD.test(raw)) gap = true; cur = null; pending = null; continue; }
        const q = qtyOf(head);
        if (pending && !q) { pushItem(pending.parts.concat(head).join(' '), cents, pending.qty); pending = null; gap = false; continue; }
        pending = null;
        if (qtyMode && !q) {
          if (gap) { if (!KW.ignore.test(low)) found.fees += cents; continue; }                // after a gap: fee, not an item
          if (cur) { if (cents) { cur.price += cents; cur.detail.push('+ ' + cleanText(head) + ' ' + (cents / 100).toFixed(2)); } continue; } // add-on
        }
        if (!q && KW.ignore.test(low)) continue;
        pushItem(q ? q.rest : head, cents, q ? q.qty : null);
        gap = false;
      } else {
        if (closed) continue;
        const q = qtyMode ? qtyOf(raw) : null;
        if (q && /[A-Za-z一-龥]{2,}/.test(q.rest)) { pending = { qty: q.qty, parts: [cleanText(q.rest)] }; cur = null; gap = false; continue; }
        const t = cleanText(raw);
        if (!/[A-Za-z一-龥]{2,}/.test(t)) continue;
        if (pending && pending.parts.length < 3) { pending.parts.push(t); continue; }
        if (cur && !gap && !KW.ignore.test(t.toLowerCase())) cur.detail.push(t);
      }
    }
    const kept = items.filter((it) => it.price > 0).map((it) => ({ name: it.name, price: it.price, qty: it.qty, detail: it.detail.join(' · ') }));
    const itemSum = kept.reduce((a, b) => a + b.price, 0);
    if (totals.length) found.total = Math.max(...totals);
    if (found.total == null) {
      const base = found.subtotal != null ? found.subtotal : itemSum + found.discount + found.fees;
      found.total = base + found.tax + found.tip;
    }
    const warn = [];
    const ref = found.preDiscount != null ? found.preDiscount : found.subtotal != null && !found.discount ? found.subtotal : null;
    if (ref != null && itemSum && Math.abs(itemSum - ref) > 1) warn.push('识别出的菜品合计(' + fmt(itemSum, '') + ')和小票上的小计(' + fmt(ref, '') + ')对不上，可能有价格识别错了或漏了一行，请对一下');
    if (!kept.length) warn.push('没有识别出菜品行，可以手动添加');
    return { items: kept, subtotal: found.subtotal, preDiscount: found.preDiscount, total: found.total, tax: found.tax, tip: found.tip, discount: found.discount, fees: found.fees, itemSum, warnings: warn };
  }

  // ---------- fuzzy match ----------
  function norm(s) { return String(s || '').toLowerCase().replace(/[\s\-_.,，。'"“”‘’()（）]/g, ''); }
  function bigrams(s) { const a = []; if (s.length < 2) return s ? [s] : []; for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2)); return a; }
  function similarity(a, b) {
    a = norm(a); b = norm(b); if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.includes(b) || b.includes(a)) return 0.6 + 0.4 * Math.min(a.length, b.length) / Math.max(a.length, b.length);
    const A = bigrams(a), B = bigrams(b); if (!A.length || !B.length) return 0;
    const set = new Map(); B.forEach((g) => set.set(g, (set.get(g) || 0) + 1));
    let hit = 0; A.forEach((g) => { if (set.get(g)) { hit++; set.set(g, set.get(g) - 1); } });
    let s = (2 * hit) / (A.length + B.length);
    // single CJK char overlap helps short dish names (牛肉面 vs 牛肉拉面)
    const ca = new Set(a.match(/[一-龥]/g) || []), cb = new Set(b.match(/[一-龥]/g) || []);
    if (ca.size && cb.size) { let c = 0; ca.forEach((x) => cb.has(x) && c++); s = Math.max(s, (0.9 * c) / Math.max(ca.size, cb.size)); }
    return s;
  }

  // ---------- natural language (voice / typed) parser ----------
  const ALL_RE = /^(大家|所有人|全部人|全体|我们|一起|everyone|everybody|all of us|all|we|us|the group|the table)$/i;
  const EVEN_RE = /平分|均分|\bAA\b|aa制|大家分摊|split\s*(it\s*)?(evenly|equally)|even\s*split|split\s*the\s*bill/i;
  const PAY_RE = [
    /(.+?)\s*(付的钱|付的款|付的|付了钱|付了|付款|买的单|买单|买了单|结的账|结账|结了账|请客|刷的卡|垫的钱|垫付|垫了|出的钱)/,
    /(.+?)\s+(paid|covered|picked up the (check|tab|bill)|got the (check|tab|bill)|put it on (his|her|their|my) card)/i,
    /(?:paid|covered)\s+by\s+(.+)/i,
    /(?:由|是)\s*(.+?)\s*(付|买单|结账)/,
  ];
  const CONSUME_VERBS = ['吃了', '点了', '要了', '喝了', '拿了', '买了', '分了', '吃的', '点的', '喝的', '要的', '吃', '点', '喝', '要',
    'had', 'ordered', 'got', 'ate', 'drank', 'took', 'shared', 'split', 'bought', 'gets', 'has'];
  const PEOPLE_LIST_RE = /(?:我们有|一共有|总共有|参与的有|有|包括|一起的有|同行的有|people\s*(?:are|were)?\s*:?|with|including|there\s*(?:are|were)\s*\w*\s*of\s*us\s*:?)\s*(.+)/i;
  const TOTAL_RE = /(?:总共|一共|合计|总计|总价|总额|加起来|total(?:\s*(?:is|was|came to|of))?|came to|altogether|in total)\D{0,6}?(\d+(?:\.\d{1,2})?)/i;
  const AMOUNT_RE = /(\d+(?:\.\d{1,2})?)\s*(块钱|块|元|刀|美元|美金|dollars?|bucks|usd|rmb)|[$¥￥]\s*(\d+(?:\.\d{1,2})?)/i;
  const QTY_STRIP = /^(一|两|二|三|四|五|六|七|八|九|十|几|半|\d+)?\s*(份|碗|杯|瓶|个|盘|串|只|根|块|笼|屉|罐|听|打|壶|斤|两|锅|桶)?(的)?/;
  const QTY_STRIP_EN = /^(a|an|the|some|one|two|three|four|five|\d+)\s+(order of\s+|orders of\s+|plate of\s+|bowl of\s+|glass of\s+|cup of\s+)?(the\s+)?/i;
  const SPLIT_NAMES = /\s*(?:、|，|,|和|跟|与|及|以及|还有|&|\band\b|\bplus\b|\/)\s*/i;

  function splitList(s) { return s.split(SPLIT_NAMES).map((x) => x.trim()).filter(Boolean); }

  // ctx: {members:[{id,name}], me: id|null, items:[{name,price}]}
  function parseUtterance(textIn, ctx) {
    ctx = ctx || {};
    const members = (ctx.members || []).map((m) => ({ ...m }));
    const knownItems = (ctx.items || []).map((it, i) => ({ ...it, idx: i }));
    let text = normalizeCnNumbers(String(textIn || '')).replace(/\s+/g, ' ').trim();
    const out = { people: [], payer: null, even: false, total: null, assignments: [], newItems: [], notes: [] };
    if (!text) return out;
    const meName = ctx.me ? (members.find((m) => m.id === ctx.me) || {}).name : null;

    const personKey = (raw) => {
      let s = String(raw || '').trim().replace(/^(然后|还有|另外|其中|and|then|also|but)\s*/i, '').replace(/(们|自己|一个人|单独|俩|两个|三个|几个)$/, '').replace(/(的|也|都|就|还|一起|together|also|both)$/i, '').trim();
      if (!s) return null;
      if (/^(我|俺|本人|me|i|myself)$/i.test(s)) return meName ? { name: meName } : { name: '我', me: true };
      if (ALL_RE.test(s)) return { all: true };
      // match existing member names (substring either way)
      const hit = members.find((m) => norm(m.name) === norm(s)) || members.find((m) => norm(s).includes(norm(m.name)) && norm(m.name).length >= 1) || members.find((m) => norm(m.name).includes(norm(s)) && norm(s).length >= 2);
      if (hit) return { name: hit.name };
      if (s.length > 12 || /\d/.test(s)) return null;
      if (/^(他|她|他们|她们|它|they|he|she|them|him|her|who|谁|人)$/i.test(s)) return null;
      return { name: s.replace(/^[A-Za-z]/, (c) => c.toUpperCase()), isNew: true };
    };
    const addPerson = (p) => { if (p && p.name && !out.people.includes(p.name)) out.people.push(p.name); };
    const peopleFrom = (s) => { const r = []; splitList(s).forEach((x) => { const p = personKey(x); if (p) { if (p.all) r.push('*'); else { r.push(p.name); addPerson(p); } } }); return r; };

    const tm = text.match(TOTAL_RE); if (tm) out.total = Math.round(parseFloat(tm[1]) * 100);
    if (EVEN_RE.test(text) && !/(.+?)(吃|点|喝|had|ordered|got)/i.test(text.replace(EVEN_RE, ''))) out.even = true;

    const KEY_RE = /吃|点|喝|要|拿|买|付|单|请客|结账|垫|分|是|归|算|有|包括|平|总|共|合计|had|ordered|got|ate|drank|took|shar|split|paid|cover|was|were|is|are|for|with|includ|total/i;
    const rawClauses = text.split(/[。；;！!？?\n，,]|\.\s+/).map((c) => c.trim()).filter(Boolean);
    const clauses = [];
    let pending = [];
    rawClauses.forEach((c) => {
      if (!KEY_RE.test(c)) {
        const prev = clauses[clauses.length - 1];
        if (prev && !pending.length && /有|包括|including|with|:|：/i.test(prev)) clauses[clauses.length - 1] = prev + '、' + c;
        else pending.push(c);
        return;
      }
      if (pending.length) { c = pending.join('、') + '、' + c; pending = []; }
      clauses.push(c);
    });
    if (pending.length) clauses.push(pending.join('、'));

    for (let c of clauses) {
      // payer
      let payerDone = false;
      for (const re of PAY_RE) {
        const m = c.match(re);
        if (m) {
          const who = m[1].replace(/^.*?(是|由|最后|结果|然后|今天)/, '').trim();
          const p = personKey(who.split(SPLIT_NAMES).pop());
          if (p && !p.all) { out.payer = p.name; addPerson(p); payerDone = true; }
          c = c.replace(m[0], ' ').trim();
          break;
        }
      }
      if (!c) continue;
      let tailAmt = '';
      const ta = c.match(/(分|分摊|共享|一起吃|shared|split)(了|的)?\s*((?:\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元|刀|美元|美金|dollars?|bucks)|[$¥￥]\s*\d+(?:\.\d{1,2})?)\s*$/i);
      if (ta) { tailAmt = ' ' + ta[3]; c = c.slice(0, ta.index + ta[1].length + (ta[2] || '').length).trim(); }
      if (EVEN_RE.test(c) && !CONSUME_VERBS.some((v) => c.includes(v) && v.length > 1 && !/分/.test(v))) {
        const subj = c.replace(EVEN_RE, '').replace(/(大家|我们)?(一起)?/, '').trim();
        if (!subj || ALL_RE.test(subj)) { out.even = true; continue; }
      }
      // explicit people list
      const pl = c.match(PEOPLE_LIST_RE);
      if (pl && !CONSUME_VERBS.some((v) => v.length > 1 && pl[1].includes(v))) {
        const listStr = pl[1].replace(/(一起|吃饭|吃的饭|去吃|出去|聚餐|在内|几个人|个人|这几个人|for dinner|for lunch).*$/i, '');
        const ps = splitList(listStr).map(personKey).filter((p) => p && !p.all);
        if (ps.length >= 2 || (ps.length && /有|包括|including|with/.test(c))) { ps.forEach(addPerson); continue; }
      }
      // "X 大家一起分 / X shared by everyone / X 我和小王分"
      let mEn = c.match(/^(?:the\s+)?(.+?)\s+(?:was|were|is|are)?\s*(?:shared|split)\s+(?:by|between|among|with)\s+(.+)$/i);
      let subjectStr = null, objectStr = null;
      if (mEn) { objectStr = mEn[1]; subjectStr = mEn[2]; }
      else if (!/吃了|点了|喝了|要了|分了/.test(c)) {
        const sm = c.match(/^(.+?)\s*(?:一起|一块|平|均)?\s*(?:分摊|分着吃|一起吃|共享|分)(?:了|的)?$/);
        if (sm) {
          // find split point: right side must be all people (or 大家)
          const body = sm[1].replace(/(?:是|由|给|被)?$/, '');
          for (let k = 1; k < body.length; k++) {
            const right = body.slice(k).replace(/^(是|由|给|被)/, '').replace(/(一起|一块)$/, '');
            const left = body.slice(0, k).replace(/(是|由|给|被)$/, '');
            if (!right) continue;
            const ps = splitList(right).map(personKey);
            const strong = ps.length && ps.every((p) => p && (p.all || !p.isNew));
            const weak = ps.length && ps.every((p) => p) && right.length <= 8;
            if (strong || (weak && k === body.length - right.length && /[、和跟与]/.test(right))) { objectStr = left; subjectStr = right; break; }
          }
        }
      }
      if (!subjectStr) {
        // subject verb object
        let best = null;
        for (const v of CONSUME_VERBS) {
          const re = /[a-z]/i.test(v) ? new RegExp('\\b' + v + '\\b', 'i') : new RegExp(v);
          const mm = c.match(re);
          if (mm && (best === null || mm.index < best.index || (mm.index === best.index && v.length > best.v.length))) best = { index: mm.index, v: mm[0] };
        }
        if (!best || best.index === 0) {
          // maybe "牛肉面是小王的" / "the burger was Bob's"
          const own = c.match(/^(.+?)\s*(?:是|归|算)\s*(.+?)\s*(?:的|吃的|点的)?$/) || c.match(/^(?:the\s+)?(.+?)\s+(?:was|is|goes to|for)\s+(.+?)(?:'s)?$/i);
          if (own) { objectStr = own[1]; subjectStr = own[2]; }
          else continue;
        } else {
          subjectStr = c.slice(0, best.index).replace(/(都|也|还|就|一起|分别|各自|各|俩|两个人|together|both|each|also|then|and)\s*$/i, '').trim();
          objectStr = c.slice(best.index + best.v.length).trim();
        }
      }
      if (tailAmt) objectStr += tailAmt;
      const whoList = peopleFrom(subjectStr);
      if (!whoList.length) continue;
      const objects = splitList(objectStr.replace(/^(了|的)/, '').replace(/(一起|together|between them|each)$/i, '')).filter((x) => !/^(饭|东西|something|food|stuff)$/i.test(x));
      for (let o of objects) {
        let price = null; const am = o.match(AMOUNT_RE);
        if (am) { price = Math.round(parseFloat(am[1] || am[3]) * 100); o = o.replace(am[0], ''); }
        o = o.replace(/(花了|花|是|共|for|at|,|，)\s*$/i, '').replace(QTY_STRIP_EN, '').replace(QTY_STRIP, '').replace(/^(了|的|个|份)/, '').trim();
        if (!o) continue;
        // match to receipt item
        let bestIt = null, bs = 0;
        knownItems.forEach((it) => { const s = similarity(o, it.name); if (s > bs) { bs = s; bestIt = it; } });
        const who = whoList.includes('*') ? ['*'] : whoList;
        if (bestIt && bs >= 0.45) out.assignments.push({ itemIndex: bestIt.idx, itemName: bestIt.name, phrase: o, people: who, score: +bs.toFixed(2) });
        else {
          out.newItems.push({ name: o, price, people: who });
        }
      }
    }
    if (out.payer && !out.people.includes(out.payer)) out.people.push(out.payer);
    if (out.even) out.notes.push('检测到“平分”');
    return out;
  }

  const api = { toCents, fmt, allocate, computeExpense, balances, settle, greedySettle, parseReceiptText, parseUtterance, similarity, cnToNum, normalizeCnNumbers };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SplitCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
