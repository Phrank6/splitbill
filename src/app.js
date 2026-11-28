/* SplitBill UI. Depends on window.SplitCore. Data lives in localStorage on this device only. */
(function () {
  'use strict';
  const C = window.SplitCore;
  const KEY = 'splitbill.v1';
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
  const NB = window.AndroidBridge || null; // native bridge when running inside the Android app

  // ---------- storage ----------
  let db = { trips: [], settings: { myName: '', currency: '¥', ocrLang: 'chi_sim+eng', voiceLang: 'zh-CN' } };
  let memOnly = false;
  try { const raw = localStorage.getItem(KEY); if (raw) db = Object.assign(db, JSON.parse(raw)); } catch (e) { memOnly = true; }
  db.settings = Object.assign({ myName: '', currency: '¥', ocrLang: 'chi_sim+eng', voiceLang: 'zh-CN' }, db.settings || {});
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { memOnly = true; toast('本地存储不可用：数据只在本次打开期间保留'); } };
  const cur = () => db.settings.currency;
  const F = (c) => C.fmt(c, cur());
  const parseMoney = (v) => (v === '' || v == null ? null : C.toCents(v));
  const money2 = (c) => (c == null ? '' : (c / 100).toFixed(2));

  // ---------- state ----------
  let view = { name: 'home' };
  let draft = null; // expense being edited
  let parsed = null; // last NL parse result
  const ui = { itemView: 'item', painter: null };
  const stack = [];
  function go(v, push = true) { if (push) stack.push(view); view = v; render(); window.scrollTo(0, 0); }
  function back() {
    if ($('.modal-bg')) { closeModal(); return true; }
    if (!stack.length) return false;
    if (view.name === 'expense' && draft && draft._dirty && !view.confirmLeave) { confirmBox('还没保存，确定离开吗？', () => { view.confirmLeave = true; back(); }); return true; }
    const leaving = view.name; view = stack.pop();
    if (leaving === 'expense') { draft = null; parsed = null; stopVoice(); }
    if (leaving === 'host') hostSess = null;
    render(); return true;
  }
  window.__onBack = () => back();

  const trip = () => db.trips.find((t) => t.id === view.tripId);
  const meIdOf = (t) => (t.members.find((m) => m.isMe) || {}).id || null;
  const memberName = (t, id) => (t.members.find((m) => m.id === id) || {}).name || '?';
  const expTotal = (e) => { const s = (e.items || []).reduce((a, it) => a + (it.price || 0), 0); return (e.baseTotal != null ? e.baseTotal : s) + (e.tip || 0); };
  const compute = (t, e) => C.computeExpense(Object.assign({}, e, { total: expTotal(e) }), t.members.map((m) => m.id));

  function ensureMember(t, name) {
    name = String(name).trim(); if (!name) return null;
    let m = t.members.find((x) => x.name === name);
    if (!m) { m = { id: uid(), name }; if (db.settings.myName && name === db.settings.myName && !t.members.some((x) => x.isMe)) m.isMe = true; t.members.push(m); }
    return m;
  }

  // ---------- UI helpers ----------
  let toastT;
  function toast(msg) { let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); } el.textContent = msg; clearTimeout(toastT); toastT = setTimeout(() => el.remove(), 2600); }
  function modal(html, onMount) {
    closeModal();
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal">' + html + '</div>';
    bg.addEventListener('click', (e) => { if (e.target === bg) closeModal(); });
    document.body.appendChild(bg); onMount && onMount(bg.firstChild);
    const f = bg.querySelector('input,textarea'); if (f && !('ontouchstart' in window)) f.focus();
    return bg.firstChild;
  }
  function closeModal() { const m = $('.modal-bg'); if (m) m.remove(); }
  function confirmBox(msg, ok, okText) {
    modal('<h2>' + esc(msg) + '</h2><div class="row" style="justify-content:flex-end"><button data-m="no">取消</button><button class="pri" data-m="yes">' + esc(okText || '确定') + '</button></div>', (m) => {
      m.querySelector('[data-m=no]').onclick = closeModal;
      m.querySelector('[data-m=yes]').onclick = () => { closeModal(); ok(); };
    });
  }
  function promptBox(title, value, ok, placeholder) {
    modal('<h2>' + esc(title) + '</h2><input id="pb" value="' + esc(value || '') + '" placeholder="' + esc(placeholder || '') + '"><div class="row" style="justify-content:flex-end;margin-top:12px"><button data-m="no">取消</button><button class="pri" data-m="yes">确定</button></div>', (m) => {
      const inp = m.querySelector('#pb');
      const done = () => { const v = inp.value.trim(); closeModal(); ok(v); };
      m.querySelector('[data-m=no]').onclick = closeModal; m.querySelector('[data-m=yes]').onclick = done;
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); });
    });
  }
  async function copyText(text) {
    if (NB && NB.share) { NB.share(text); return; }
    try { await navigator.clipboard.writeText(text); toast('已复制'); }
    catch (e) { modal('<h2>复制下面的文字</h2><textarea style="min-height:200px" readonly>' + esc(text) + '</textarea><div class="row" style="justify-content:flex-end;margin-top:10px"><button data-m="no">关闭</button></div>', (m) => { m.querySelector('[data-m=no]').onclick = closeModal; const ta = m.querySelector('textarea'); ta.select(); }); }
  }

  // ---------- render ----------
  const app = $('#app');
  function render() {
    if (view.name === 'home') app.innerHTML = renderHome();
    else if (view.name === 'trip') { if (!trip()) { view = { name: 'home' }; return render(); } app.innerHTML = renderTrip(); }
    else if (view.name === 'expense') { app.innerHTML = renderExpense(); updateCalc(); }
    else if (view.name === 'settle') app.innerHTML = renderSettle();
    else if (view.name === 'settings') app.innerHTML = renderSettings();
    else if (view.name === 'host') { if (!draft || !draft.online) { view = stack.pop() || { name: 'home' }; return render(); } app.innerHTML = renderHost(); }
    else if (view.name === 'join') app.innerHTML = renderJoin();
    if (view.name !== 'host' && view.name !== 'join') unsubscribe();
  }

  function renderHome() {
    const trips = db.trips.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return `<header class="top"><h1>🧾 分账</h1><button class="ghost" data-act="settings" aria-label="设置">⚙️</button></header>
    ${memOnly ? '<div class="warn">当前环境不能本地存储，关掉页面后数据会丢失。可以在设置里导出备份。</div>' : ''}
    <div class="card"><div class="row nw"><div class="grow"><b>拍小票，一键分账</b><div class="mute">拍照识别 → 说一句谁吃了什么 → 自动算出每人该转多少</div></div></div>
      <div class="row" style="margin-top:12px"><button class="pri grow" data-act="quick">⚡ 快速分一单</button><button class="grow" data-act="newTrip">🧳 新建旅程</button></div></div>
    <div class="card list"><h3>旅程和账单</h3>
      ${trips.length ? trips.map((t) => { const tot = t.expenses.reduce((a, e) => a + expTotal(e), 0); return `<div class="listrow" data-act="openTrip" data-id="${t.id}"><div class="grow"><b>${esc(t.name)}</b><div class="mute">${t.members.length} 人 · ${t.expenses.length} 笔${t.quick ? ' · 单次' : ''}</div></div><div class="money">${F(tot)}</div></div>`; }).join('') : '<div class="mute">还没有记录。点上面开始。</div>'}
    </div>`;
  }

  function renderTrip() {
    const t = trip(); const { bal, paid, consumed } = C.balances(t);
    const tot = t.expenses.reduce((a, e) => a + expTotal(e), 0);
    return `<header class="top"><button class="ghost" data-act="back">←</button><h1>${esc(t.name)}</h1><button class="ghost" data-act="tripMenu">⋯</button></header>
    <div class="card"><div class="mute">总花费</div><div class="big money">${F(tot)}</div>
      <label class="f">成员（点名字改名 / 设为“我” / 删除）</label>
      <div class="chips">${t.members.map((m) => `<span class="chip ${m.isMe ? 'me' : ''}" data-act="member" data-id="${m.id}">${esc(m.name)}</span>`).join('')}<span class="chip" data-act="addMember">＋ 添加</span></div></div>
    ${t.members.length && t.expenses.length ? `<div class="card"><h3>谁垫了多少 · 谁花了多少</h3><table class="bal"><tr><th>成员</th><th>付了</th><th>消费</th><th>净额</th></tr>
      ${t.members.map((m) => `<tr><td>${esc(m.name)}</td><td class="money">${F(paid[m.id])}</td><td class="money">${F(consumed[m.id])}</td><td class="money ${bal[m.id] > 0 ? 'pos' : bal[m.id] < 0 ? 'neg' : ''}">${bal[m.id] > 0 ? '+' : ''}${F(bal[m.id])}</td></tr>`).join('')}</table>
      <button class="pri" style="width:100%;margin-top:12px" data-act="settle">💸 生成最少转账方案</button></div>` : ''}
    <div class="card list"><h3>消费记录</h3>
      ${t.expenses.length ? t.expenses.slice().reverse().map((e) => `<div class="listrow" data-act="editExp" data-id="${e.id}"><div class="grow"><b>${esc(e.title || '未命名')}</b><div class="mute">${esc(memberName(t, e.payerId))} 付款 · ${e.mode === 'even' ? '平分' : '按菜品'}${e.date ? ' · ' + esc(e.date) : ''}</div></div><div class="money">${F(expTotal(e))}</div></div>`).join('') : '<div class="mute">还没有消费。点下面“记一笔”。</div>'}
    </div>
    <div class="fab"><button class="pri" data-act="newExp">＋ 记一笔</button></div>`;
  }

  function chipRow(t, selected, act, extra) {
    return `<div class="chips">${t.members.map((m) => `<span class="chip ${selected.includes(m.id) ? 'on' : ''} ${m.isMe ? 'me' : ''}" data-act="${act}" data-id="${m.id}" ${extra || ''}>${esc(m.name)}</span>`).join('')}<span class="chip" data-act="addMember">＋</span></div>`;
  }

  function renderExpense() {
    const t = trip(), e = draft;
    const parts = e.participants;
    const sttVoice = voiceSupported();
    return `<header class="top"><button class="ghost" data-act="back">←</button><h1>${e._new ? '记一笔' : '编辑账单'}</h1><button class="pri sm" data-act="saveExp">保存</button></header>
    <div class="card"><div class="row nw"><input class="grow" data-bind="title" placeholder="名称，例如：晚饭 火锅" value="${esc(e.title)}"><input type="date" style="width:150px" data-bind="date" value="${esc(e.date || '')}"></div>
      <label class="f">谁付的钱</label>${chipRow(t, e.payerId ? [e.payerId] : [], 'payer')}
      <label class="f">分账方式</label><div class="seg"><button data-act="mode" data-v="items" class="${e.mode === 'items' ? 'on' : ''}">按菜品比例</button><button data-act="mode" data-v="even" class="${e.mode === 'even' ? 'on' : ''}">平分</button></div>
      <label class="f">参与的人</label>${chipRow(t, parts, 'part')}
    </div>

    <div class="card"><h3>🧾 小票</h3>
      <div class="row"><button class="grow" data-act="scan" data-v="camera">📷 拍照</button><button class="grow" data-act="scan" data-v="gallery">🖼️ 选图片</button><button class="grow" data-act="pasteReceipt">📝 粘贴</button></div>
      <input type="file" id="fileCam" accept="image/*" capture="environment" class="hidden"><input type="file" id="fileGal" accept="image/*" class="hidden">
      <div id="ocrStatus"></div>
      ${e.thumb ? `<img class="thumb" src="${e.thumb}" alt="小票">` : ''}
    </div>

    <div class="card"><h3>🎤 说一句谁吃了什么</h3>
      <div class="row nw"><button class="mic ${voiceOn ? 'live' : ''}" data-act="voice" ${sttVoice ? '' : 'disabled'} aria-label="语音">🎤</button>
      <div class="grow mute">${sttVoice ? '点一下开始说，再点一下结束。' : '这个浏览器不支持语音识别，可以直接在下面打字（手机键盘的语音输入也可以）。'}<br>例：“我、小王、小李三个人，小王付的。小王吃了牛肉面和可乐，我和小李分了鸡翅，饺子大家一起分”</div></div>
      <textarea id="nlText" placeholder="也可以直接打字描述…" style="margin-top:10px">${esc(e._nl || '')}</textarea>
      <div class="row" style="margin-top:8px"><button class="pri" data-act="parseNL">解析</button><select id="voiceLang" style="width:auto" data-act-change="voiceLang"><option value="zh-CN" ${db.settings.voiceLang === 'zh-CN' ? 'selected' : ''}>中文</option><option value="en-US" ${db.settings.voiceLang === 'en-US' ? 'selected' : ''}>English</option></select></div>
      <div id="nlResult"></div>
    </div>

    <div class="card"><div class="row nw"><h3 class="grow" style="margin:0">📱 让大家自己选</h3></div>
      <div class="mute" style="margin:6px 0 10px">生成二维码，朋友扫码后在自己手机上勾选吃了什么，你这边实时看到谁填完了。</div>
      ${e.online ? `<button class="pri" style="width:100%" data-act="openHost">查看填写进度 · ${esc(e.online.code)}</button>` : '<button style="width:100%" data-act="shareOnline">生成二维码</button>'}
    </div>

    <div class="card" id="itemsCard"><div class="row nw"><h3 class="grow" style="margin:0">谁吃了什么 ${e.mode === 'even' ? '<span class="pill">平分模式下只做记录</span>' : ''}</h3><button class="sm" data-act="addItem">＋ 菜品</button></div>
      <div class="seg" style="margin:10px 0 4px"><button data-act="itemView" data-v="item" class="${ui.itemView === 'item' ? 'on' : ''}">按菜品</button><button data-act="itemView" data-v="person" class="${ui.itemView === 'person' ? 'on' : ''}">按人勾选</button></div>
      <div id="items">${!e.items.length ? '<div class="mute" style="padding-top:8px">没有菜品。拍小票、语音描述，或点“＋ 菜品”手动添加。平分的话可以不填菜品，直接填总金额。</div>' : ui.itemView === 'person' ? personRows(t, e) : peopleBar(t, e) + e.items.map((it, i) => itemRow(t, it, i)).join('')}</div>
    </div>

    <div class="card"><h3>金额</h3>
      <div class="row nw"><span class="grow">菜品合计</span><span class="money" id="itemSum"></span></div>
      <label class="f">小票总金额（含税 / 服务费 / 折扣；不填就等于菜品合计）</label><input inputmode="decimal" data-bind="baseTotal" value="${money2(e.baseTotal)}" placeholder="例如 107.00">
      <label class="f">另加小费</label><div class="row nw"><input class="grow" inputmode="decimal" data-bind="tip" value="${e.tip ? money2(e.tip) : ''}" placeholder="0"><button class="sm" data-act="tipPct" data-v="15">15%</button><button class="sm" data-act="tipPct" data-v="18">18%</button><button class="sm" data-act="tipPct" data-v="20">20%</button></div>
      <div class="row nw" style="margin-top:12px"><b class="grow">实付总额</b><b class="money big" id="grand"></b></div>
      <div class="mute" id="factor"></div>
    </div>

    <div class="card" id="calc"></div>
    ${e._new ? '' : '<button class="danger" style="width:100%" data-act="delExp">删除这笔</button>'}`;
  }

  function personRows(t, e) {
    const parts = e.participants.filter((id) => t.members.some((m) => m.id === id));
    if (!parts.length) return '<div class="mute" style="padding-top:8px">先在上面添加参与的人。</div>';
    const r = compute(t, e);
    const shared = e.items.filter((it) => !it.shares.filter((id) => parts.includes(id)).length);
    return parts.map((id) => {
      const mine = e.items.filter((it) => it.shares.includes(id));
      return `<div class="listrow" data-act="pickFor" data-id="${id}"><div class="grow" style="min-width:0"><b>${esc(memberName(t, id))}</b>${id === e.payerId ? ' <span class="pill">付款人</span>' : ''}<div class="mute" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${mine.length ? mine.map((it) => esc(it.name || '未命名') + (it.shares.length > 1 ? '(÷' + it.shares.length + ')' : '')).join('、') : '还没选'}</div></div><span class="money">${F(r.shares[id] || 0)}</span><span class="mute">选 ›</span></div>`;
    }).join('') + (shared.length ? `<div class="mute" style="padding-top:8px">大家分（没指定人）：${shared.map((it) => esc(it.name || '未命名')).join('、')}</div>` : '');
  }

  // Multi-select dish picker: options [{id,name,price,final,others:[names],checked}]
  function pickerModal(title, opts, onDone, extraHtml) {
    const sel = new Set(opts.filter((o) => o.checked).map((o) => o.id));
    const m = modal(`<h2>${esc(title)}</h2>${extraHtml || ''}<div class="row" style="margin-bottom:6px"><button class="sm" data-m="all">全选</button><button class="sm" data-m="none">清空</button></div>
      <div id="pk">${opts.map((o) => `<label class="listrow" style="cursor:pointer"><input type="checkbox" style="width:22px;height:22px;flex:none" value="${esc(o.id)}" ${o.checked ? 'checked' : ''}><div class="grow" style="min-width:0;word-break:break-word"><b>${esc(o.name || '未命名')}</b>${o.detail ? `<div class="idetail">${esc(o.detail)}</div>` : ''}${o.others && o.others.length ? `<div class="mute">${esc(o.others.join('、'))} 也选了</div>` : ''}</div><span class="money">${o.final != null ? F(o.final) : F(o.price)}</span></label>`).join('') || '<div class="mute">没有可选的项目</div>'}</div>
      <div class="row" style="justify-content:flex-end;margin-top:12px;position:sticky;bottom:0;background:var(--card);padding-top:8px"><button data-m="no">取消</button><button class="pri" data-m="yes">完成（<span id="pkn">${sel.size}</span>）</button></div>`, (md) => {
      const boxes = () => [...md.querySelectorAll('#pk input')];
      const count = () => (md.querySelector('#pkn').textContent = boxes().filter((b) => b.checked).length);
      md.querySelector('#pk').addEventListener('change', count);
      md.querySelector('[data-m=all]').onclick = () => { boxes().forEach((b) => (b.checked = true)); count(); };
      md.querySelector('[data-m=none]').onclick = () => { boxes().forEach((b) => (b.checked = false)); count(); };
      md.querySelector('[data-m=no]').onclick = closeModal;
      md.querySelector('[data-m=yes]').onclick = () => { const ids = boxes().filter((b) => b.checked).map((b) => b.value); closeModal(); onDone(ids); };
    });
    return m;
  }

  function peopleBar(t, e) {
    const parts = e.participants.filter((id) => t.members.some((m) => m.id === id));
    if (!parts.length) return '<div class="mute" style="padding:8px 0">先在上面添加参与的人。</div>';
    const p = ui.painter && parts.includes(ui.painter) ? ui.painter : null;
    return `<div class="pbar"><div class="mute" style="margin-bottom:6px">${p ? `正在给 <b>${esc(memberName(t, p))}</b> 选菜：点菜卡片添加 / 取消，再点一次名字结束` : '把名字<b>拖到</b>菜上，或者先<b>点一个名字</b>再连续点菜'}</div>
      <div class="chips">${parts.map((id) => `<span class="chip dchip ${p === id ? 'paint' : ''}" data-drag="${id}">${esc(memberName(t, id))}</span>`).join('')}</div></div>`;
  }

  function itemRow(t, it, i) {
    const parts = draft.participants;
    const who = it.shares.filter((id) => parts.includes(id));
    return `<div class="icard ${ui.painter ? 'painting' : ''} ${ui.painter && who.includes(ui.painter) ? 'mine' : ''}" data-drop="${i}">
      <div class="row nw" style="align-items:flex-start">${it.qty > 1 ? `<span class="qtyb">×${it.qty}</span>` : ''}<textarea class="iname" rows="1" data-ibind="name" data-i="${i}" placeholder="菜名">${esc(it.name)}</textarea><button class="ghost sm" data-act="delItem" data-i="${i}" aria-label="删除">✕</button></div>
      ${it.detail ? `<div class="idetail">${esc(it.detail)}</div>` : ''}
      <div class="row nw iprice"><span class="mute">小票价</span><input class="price" inputmode="decimal" data-ibind="price" data-i="${i}" value="${money2(it.price)}" placeholder="0.00"><span class="grow"></span><span class="mute">实付</span><b class="final money" data-final="${i}"></b></div>
      <div class="chips who"><span class="chip ${who.length ? '' : 'on'}" data-act="itemAll" data-i="${i}">所有人</span>${parts.map((id) => `<span class="chip ${who.includes(id) ? 'on' : ''}" data-act="itemWho" data-i="${i}" data-id="${id}">${esc(memberName(t, id))}</span>`).join('')}</div>
      <div class="splitinfo" data-split="${i}"></div>
      ${who.length >= 2 || it.qty > 1 ? `<div class="row" style="margin-top:6px">${who.length >= 2 ? `<button class="sm" data-act="itemWeights" data-i="${i}">⚖️ 不平分？调比例</button>` : ''}${it.qty > 1 ? `<button class="sm" data-act="itemSplitQty" data-i="${i}">✂️ 拆成 ${it.qty} 份分别选</button>` : ''}</div>` : ''}
    </div>`;
  }
  function autosize() { document.querySelectorAll('textarea.iname').forEach((ta) => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }); }

  function updateCalc() {
    const t = trip(), e = draft; if (!e || !$('#calc')) return;
    const r = compute(t, e);
    const grand = expTotal(e);
    $('#itemSum').textContent = F(r.itemSum);
    $('#grand').textContent = F(grand);
    $('#factor').textContent = e.mode === 'items' && r.itemSum && grand !== r.itemSum ? `比例系数 ×${(grand / r.itemSum).toFixed(4)}：税、服务费、小费、折扣按每道菜价格比例摊进去` : '';
    e.items.forEach((it, i) => {
      const el = document.querySelector(`[data-final="${i}"]`); if (el) el.textContent = r.itemSum ? F(r.itemFinal[i] || 0) : '';
      const si = document.querySelector(`[data-split="${i}"]`); if (!si) return;
      if (e.mode !== 'items') { si.textContent = '平分模式：菜品只做记录'; return; }
      const parts = e.participants.filter((id) => t.members.some((m) => m.id === id));
      const own = it.shares.filter((id) => parts.includes(id));
      const who = own.length ? own : parts;
      if (!who.length) { si.textContent = ''; return; }
      const w = it.weights && it.weights.length === own.length && own.length ? it.weights : who.map(() => 1);
      const amt = C.allocate(r.itemFinal[i] || 0, w);
      const even = w.every((x) => x === w[0]);
      if (even) si.innerHTML = `${own.length ? esc(who.map((id) => memberName(t, id)).join('、')) : '所有人'}${who.length > 1 ? '均分' : ''} · ${who.length > 1 ? '每人约 ' : ''}<b>${F(amt[0])}</b>`;
      else si.innerHTML = who.map((id, k) => `${esc(memberName(t, id))} ${w[k]}份 <b>${F(amt[k])}</b>`).join(' · ');
    });
    autosize();
    const payer = e.payerId;
    const parts = e.participants.filter((id) => t.members.some((m) => m.id === id));
    let html = '<h3>每人应付</h3>';
    if (!parts.length) html += '<div class="mute">先添加成员并选择参与的人。</div>';
    else {
      if (e.mode === 'items' && e.baseTotal != null && r.itemSum && Math.abs(e.baseTotal - r.itemSum) / r.itemSum > 0.35) html += '<div class="warn">小票总金额和菜品合计差得比较多，检查一下有没有漏识别的菜。</div>';
      html += parts.map((id) => `<div class="row nw item"><span class="grow">${esc(memberName(t, id))}${id === payer ? ' <span class="pill">付款人</span>' : ''}</span><b class="money">${F(r.shares[id])}</b></div>`).join('');
      if (payer) {
        const lines = parts.filter((id) => id !== payer && r.shares[id] > 0).map((id) => `${memberName(t, id)} → ${memberName(t, payer)}  ${F(r.shares[id])}`);
        html += `<div class="ok" style="white-space:pre-line">${lines.length ? esc(lines.join('\n')) : '没有人需要转账'}</div><button class="sm" data-act="copyExp">复制给群里</button>`;
      } else html += '<div class="mute">选择付款人后会显示谁该转给谁。</div>';
    }
    $('#calc').innerHTML = html;
  }

  function renderSettle() {
    const t = trip(); const { bal } = C.balances(t); const tr = C.settle(bal);
    const text = settleText(t, tr);
    return `<header class="top"><button class="ghost" data-act="back">←</button><h1>结算方案</h1></header>
    <div class="card"><div class="mute">${esc(t.name)} · 共 ${t.expenses.length} 笔 · 最少 ${tr.length} 次转账</div>
      ${tr.length ? tr.map((x) => `<div class="transfer"><b>${esc(memberName(t, x.from))}</b><span class="arrow">→</span><b class="grow">${esc(memberName(t, x.to))}</b><b class="money">${F(x.amount)}</b></div>`).join('') : '<div class="ok">已经两清了 🎉</div>'}
    </div>
    <div class="card"><div class="mute">这个方案先算出每个人的净额（垫付的 − 自己消费的），再找能互相抵消的小组，让转账次数尽量少，最多 ${Math.max(0, t.members.length - 1)} 次。</div>
    <button class="pri" style="width:100%;margin-top:12px" data-act="copySettle">复制发到群里</button></div>
    <textarea class="hidden" id="settleText">${esc(text)}</textarea>`;
  }
  function settleText(t, tr) {
    const lines = [`【${t.name}】结算`, `共 ${t.expenses.length} 笔，总计 ${F(t.expenses.reduce((a, e) => a + expTotal(e), 0))}`];
    t.expenses.forEach((e) => lines.push(`· ${e.title || '未命名'}：${memberName(t, e.payerId)} 付 ${F(expTotal(e))}`));
    lines.push('', '转账：');
    tr.forEach((x) => lines.push(`${memberName(t, x.from)} → ${memberName(t, x.to)}：${F(x.amount)}`));
    if (!tr.length) lines.push('已两清');
    return lines.join('\n');
  }

  function renderSettings() {
    const s = db.settings;
    return `<header class="top"><button class="ghost" data-act="back">←</button><h1>设置</h1></header>
    <div class="card"><label class="f">我的名字（语音里说“我”时用）</label><input data-sbind="myName" value="${esc(s.myName)}" placeholder="例如 刘率">
      <label class="f">货币符号</label><div class="chips">${['¥', '$', '€', '£', 'HK$', '₩', '¥(JPY)'].map((c) => `<span class="chip ${s.currency === c.replace('(JPY)', '') ? 'on' : ''}" data-act="currency" data-v="${c.replace('(JPY)', '')}">${c}</span>`).join('')}</div>
      <label class="f">小票识别语言（网页版）</label><select data-sbind="ocrLang"><option value="chi_sim+eng" ${s.ocrLang === 'chi_sim+eng' ? 'selected' : ''}>中文 + 英文</option><option value="eng" ${s.ocrLang === 'eng' ? 'selected' : ''}>仅英文（更快）</option><option value="chi_tra+eng" ${s.ocrLang === 'chi_tra+eng' ? 'selected' : ''}>繁体中文 + 英文</option></select>
    </div>
    <div class="card"><h3>联机（扫码一起选）</h3><label class="f" style="margin-top:0">服务器地址</label><input data-sbind="server" value="${esc(s.server || '')}" placeholder="${/^https?:$/.test(location.protocol) ? esc(location.origin) + '（当前网页）' : 'https://… 或 http://192.168.x.x:8787'}">
      <div class="mute" style="margin-top:6px">运行 node server/server.js 后填它的地址。网页本身就是从服务器打开的话可以留空。</div>
      <label class="f">我的收款方式（显示给朋友）</label><input data-sbind="payInfo" value="${esc(s.payInfo || '')}" placeholder="Venmo @… / Zelle / 微信"></div>
    <div class="card"><h3>数据</h3><div class="mute">所有数据只存在这台设备的浏览器 / App 里，不会上传。换手机前先导出。</div>
      <div class="row" style="margin-top:10px"><button data-act="export">导出备份</button><button data-act="import">导入备份</button><button class="danger" data-act="wipe">清空全部</button></div>
      <input type="file" id="importFile" accept=".json,application/json,text/plain" class="hidden"></div>
    <div class="card mute">识别说明：网页版小票识别用的是浏览器里运行的 Tesseract（第一次要下载约 10–20MB 的识别模型，之后会缓存）；安卓 App 用的是手机本地的 Google ML Kit，不联网。网页版语音识别用的是浏览器自带的语音接口，在 Chrome 里音频会发到 Google 服务器转文字；安卓 App 优先使用手机离线语音包。</div>`;
  }

  // ---------- actions ----------
  function newExpense(t) {
    const me = meIdOf(t);
    return { id: uid(), _new: true, title: '', date: new Date().toISOString().slice(0, 10), payerId: me || (t.members[0] || {}).id || null, mode: 'items', baseTotal: null, tip: 0, items: [], participants: t.members.map((m) => m.id), thumb: null };
  }
  function touch(t) { t.updatedAt = Date.now(); }

  const actions = {
    back: () => back(),
    settings: () => go({ name: 'settings' }),
    quick: () => {
      const t = { id: uid(), name: '账单 ' + new Date().toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }), quick: true, members: [], expenses: [], updatedAt: Date.now() };
      if (db.settings.myName) t.members.push({ id: uid(), name: db.settings.myName, isMe: true });
      db.trips.push(t); save();
      go({ name: 'trip', tripId: t.id });
      draft = newExpense(t); go({ name: 'expense', tripId: t.id });
    },
    newTrip: () => {
      modal(`<h2>新建旅程</h2><label class="f">名字</label><input id="tn" placeholder="例如：圣诞节 优胜美地"><label class="f">成员（用逗号、空格或顿号隔开）</label><input id="tm" placeholder="刘率, 小王, 小李" value="${esc(db.settings.myName)}"><div class="row" style="justify-content:flex-end;margin-top:14px"><button data-m="no">取消</button><button class="pri" data-m="yes">创建</button></div>`, (m) => {
        m.querySelector('[data-m=no]').onclick = closeModal;
        m.querySelector('[data-m=yes]').onclick = () => {
          const name = m.querySelector('#tn').value.trim() || '新旅程';
          const t = { id: uid(), name, members: [], expenses: [], updatedAt: Date.now() };
          m.querySelector('#tm').value.split(/[,，、;；\s]+/).filter(Boolean).forEach((n) => ensureMember(t, n));
          db.trips.push(t); save(); closeModal(); go({ name: 'trip', tripId: t.id });
        };
      });
    },
    openTrip: (el) => go({ name: 'trip', tripId: el.dataset.id }),
    tripMenu: () => {
      const t = trip();
      modal(`<h2>${esc(t.name)}</h2><div style="display:grid;gap:8px"><button data-m="rename">重命名</button><button data-m="copy">复制结算文字</button><button class="danger" data-m="del">删除这个旅程</button><button data-m="no">取消</button></div>`, (m) => {
        m.querySelector('[data-m=no]').onclick = closeModal;
        m.querySelector('[data-m=rename]').onclick = () => promptBox('重命名', t.name, (v) => { if (v) { t.name = v; touch(t); save(); render(); } });
        m.querySelector('[data-m=copy]').onclick = () => { closeModal(); copyText(settleText(t, C.settle(C.balances(t).bal))); };
        m.querySelector('[data-m=del]').onclick = () => confirmBox('删除“' + t.name + '”？不能恢复', () => { db.trips = db.trips.filter((x) => x !== t); save(); stack.length = 0; view = { name: 'home' }; render(); }, '删除');
      });
    },
    addMember: () => promptBox('添加成员', '', (v) => {
      if (!v) return; const t = trip();
      const added = v.split(/[,，、;；]+/).map((n) => ensureMember(t, n)).filter(Boolean);
      if (draft) added.forEach((m) => { if (!draft.participants.includes(m.id)) draft.participants.push(m.id); if (!draft.payerId) draft.payerId = m.id; });
      touch(t); save(); rerenderKeepScroll();
    }, '可以一次输入多个，用逗号隔开'),
    member: (el) => {
      const t = trip(), m = t.members.find((x) => x.id === el.dataset.id);
      const used = t.expenses.some((e) => e.payerId === m.id || e.participants.includes(m.id) || e.items.some((it) => it.shares.includes(m.id)));
      modal(`<h2>${esc(m.name)}</h2><div style="display:grid;gap:8px"><button data-m="rename">改名</button><button data-m="me">${m.isMe ? '取消“我”' : '这是我'}</button><button class="danger" data-m="del">${used ? '删除（会从所有账单里移除）' : '删除'}</button><button data-m="no">取消</button></div>`, (md) => {
        md.querySelector('[data-m=no]').onclick = closeModal;
        md.querySelector('[data-m=rename]').onclick = () => promptBox('改名', m.name, (v) => { if (v) { m.name = v; save(); render(); } });
        md.querySelector('[data-m=me]').onclick = () => { const was = m.isMe; t.members.forEach((x) => (x.isMe = false)); m.isMe = !was; if (m.isMe && !db.settings.myName) db.settings.myName = m.name; save(); closeModal(); render(); };
        md.querySelector('[data-m=del]').onclick = () => confirmBox('删除 ' + m.name + '？', () => {
          t.members = t.members.filter((x) => x !== m);
          t.expenses.forEach((e) => { e.participants = e.participants.filter((id) => id !== m.id); e.items.forEach((it) => (it.shares = it.shares.filter((id) => id !== m.id))); if (e.payerId === m.id) e.payerId = null; });
          save(); render();
        }, '删除');
      });
    },
    newExp: () => { draft = newExpense(trip()); go({ name: 'expense', tripId: view.tripId }); },
    editExp: (el) => { const e = trip().expenses.find((x) => x.id === el.dataset.id); draft = JSON.parse(JSON.stringify(e)); go({ name: 'expense', tripId: view.tripId }); },
    saveExp: () => {
      const t = trip(), e = draft;
      if (!t.members.length) return toast('先添加至少一个成员');
      if (!e.payerId) return toast('选一下谁付的钱');
      if (!expTotal(e)) return toast('金额是 0：拍小票、添加菜品或填写总金额');
      if (!e.title) e.title = e.items.length ? e.items.slice(0, 2).map((x) => x.name).join('、') + (e.items.length > 2 ? '等' : '') : '消费';
      const clean = JSON.parse(JSON.stringify(e)); delete clean._new; delete clean._dirty; delete clean._nl;
      const i = t.expenses.findIndex((x) => x.id === e.id);
      if (i >= 0) t.expenses[i] = clean; else t.expenses.push(clean);
      touch(t); save(); draft._dirty = false; view.confirmLeave = true; toast('已保存'); back();
    },
    delExp: () => confirmBox('删除这笔消费？', () => { const t = trip(); t.expenses = t.expenses.filter((x) => x.id !== draft.id); touch(t); save(); draft._dirty = false; view.confirmLeave = true; back(); }, '删除'),
    payer: (el) => { draft.payerId = el.dataset.id; draft._payerTouched = true; dirty(); rerenderKeepScroll(); },
    part: (el) => { const id = el.dataset.id, p = draft.participants; const i = p.indexOf(id); if (i >= 0) p.splice(i, 1); else p.push(id); dirty(); rerenderKeepScroll(); },
    mode: (el) => { draft.mode = el.dataset.v; dirty(); rerenderKeepScroll(); },
    addItem: () => { draft.items.push({ id: uid(), name: '', price: 0, shares: [] }); dirty(); rerenderKeepScroll(); const ins = document.querySelectorAll('[data-ibind=name]'); ins.length && ins[ins.length - 1].focus(); },
    delItem: (el) => { draft.items.splice(+el.dataset.i, 1); dirty(); rerenderKeepScroll(); },
    itemAll: (el) => { const it = draft.items[+el.dataset.i]; it.shares = []; delete it.weights; dirty(); rerenderKeepScroll(); },
    itemWho: (el) => { toggleShare(+el.dataset.i, el.dataset.id); rerenderKeepScroll(); },
    itemWeights: (el) => {
      const t = trip(), it = draft.items[+el.dataset.i];
      const own = it.shares.filter((id) => draft.participants.includes(id));
      const w = it.weights && it.weights.length === own.length ? it.weights.slice() : own.map(() => 1);
      const r = compute(t, draft), fin = r.itemFinal[+el.dataset.i] || 0;
      const body = () => { const a = C.allocate(fin, w); return own.map((id, k) => `<div class="row nw item"><b class="grow">${esc(memberName(t, id))}</b><button class="sm" data-w="${k}" data-d="-1" style="width:40px">−</button><b style="width:44px;text-align:center">${w[k]} 份</b><button class="sm" data-w="${k}" data-d="1" style="width:40px">＋</button><span class="money" style="width:80px;text-align:right">${F(a[k])}</span></div>`).join(''); };
      modal(`<h2>${esc(it.name || '这道菜')} 怎么分</h2><div class="mute">按“份数”比例分这道菜的实付 ${F(fin)}。比如一个人吃了两份就设 2。</div><div id="wb">${body()}</div><div class="row" style="justify-content:space-between;margin-top:12px"><button data-m="reset">恢复均分</button><div class="row"><button data-m="no">取消</button><button class="pri" data-m="yes">确定</button></div></div>`, (m) => {
        m.querySelector('#wb').onclick = (ev) => { const b = ev.target.closest('[data-w]'); if (!b) return; const k = +b.dataset.w; w[k] = Math.max(0, Math.min(20, w[k] + +b.dataset.d)); if (w.every((x) => !x)) w[k] = 1; m.querySelector('#wb').innerHTML = body(); };
        m.querySelector('[data-m=no]').onclick = closeModal;
        m.querySelector('[data-m=reset]').onclick = () => { delete it.weights; closeModal(); dirty(); rerenderKeepScroll(); };
        m.querySelector('[data-m=yes]').onclick = () => { it.shares = own; it.weights = w.every((x) => x === w[0]) ? undefined : w; if (!it.weights) delete it.weights; closeModal(); dirty(); rerenderKeepScroll(); };
      });
    },
    itemSplitQty: (el) => {
      const i = +el.dataset.i, it = draft.items[i], n = it.qty;
      const prices = C.allocate(it.price, new Array(n).fill(1));
      const copies = prices.map((p, k) => ({ id: uid(), name: it.name + ' (' + (k + 1) + '/' + n + ')', price: p, qty: 1, detail: k === 0 ? it.detail : '', shares: [] }));
      draft.items.splice(i, 1, ...copies); dirty(); rerenderKeepScroll(); toast('已拆成 ' + n + ' 份，每份可以选不同的人');
    },
    tipPct: (el) => { const s = draft.items.reduce((a, it) => a + (it.price || 0), 0); const base = s || draft.baseTotal || 0; draft.tip = Math.round((base * +el.dataset.v) / 100); dirty(); rerenderKeepScroll(); },
    copyExp: () => { const t = trip(), e = draft, r = compute(t, e); copyText([`【${e.title || '账单'}】${F(expTotal(e))}，${memberName(t, e.payerId)} 付款`].concat(e.participants.filter((id) => id !== e.payerId && r.shares[id] > 0).map((id) => `${memberName(t, id)} → ${memberName(t, e.payerId)}：${F(r.shares[id])}`)).join('\n')); },
    settle: () => go({ name: 'settle', tripId: view.tripId }),
    copySettle: () => copyText($('#settleText').value),
    scan: (el) => ensureMe(() => { if (draft && !draft._payerTouched && meIdOf(trip())) draft.payerId = meIdOf(trip()); startScan(el.dataset.v); }),
    itemView: (el) => { ui.itemView = el.dataset.v; ui.painter = null; rerenderKeepScroll(); },
    pickFor: (el) => {
      const t = trip(), e = draft, id = el.dataset.id, r = compute(t, e);
      const parts = e.participants;
      const opts = e.items.map((it, i) => ({ id: it.id, name: (it.qty > 1 ? '×' + it.qty + ' ' : '') + it.name, detail: it.detail, price: it.price, final: e.mode === 'items' ? r.itemFinal[i] : null,
        checked: it.shares.includes(id), others: it.shares.filter((x) => x !== id).map((x) => memberName(t, x)) }));
      pickerModal(memberName(t, id) + ' 吃了什么？', opts, (ids) => {
        e.items.forEach((it) => {
          const want = ids.includes(it.id), has = it.shares.includes(id);
          if (want && !has) { it.shares.push(id); delete it.weights; }
          if (!want && has) { it.shares = it.shares.filter((x) => x !== id); delete it.weights; }
        });
        dirty(); rerenderKeepScroll();
      }, '<div class="mute" style="margin-bottom:8px">多人选同一道菜会在他们之间平分。没人选的菜按“大家分”。</div>');
    },
    pasteReceipt: () => modal('<h2>粘贴小票文字</h2><div class="mute">每行一道菜，例如“牛肉面 25.00”。也可以包含小计、税、合计等行。</div><textarea id="rt" style="min-height:200px;margin-top:8px" placeholder="牛肉面 25.00&#10;宫保鸡丁 38.00&#10;合计 63.00"></textarea><div class="row" style="justify-content:flex-end;margin-top:10px"><button data-m="no">取消</button><button class="pri" data-m="yes">识别</button></div>', (m) => {
      m.querySelector('[data-m=no]').onclick = closeModal;
      m.querySelector('[data-m=yes]').onclick = () => { const v = m.querySelector('#rt').value; closeModal(); applyReceiptText(v); };
    }),
    voice: () => (voiceOn ? stopVoice() : startVoice()),
    parseNL: () => doParse(),
    applyNL: () => applyParse(),
    currency: (el) => { db.settings.currency = el.dataset.v; save(); render(); },
    export: () => {
      const text = JSON.stringify({ app: 'splitbill', v: 1, exportedAt: new Date().toISOString(), db }, null, 1);
      if (NB && NB.saveFile) return NB.saveFile('splitbill-backup.json', text);
      try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = 'splitbill-backup-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); a.remove(); } catch (e) {}
      setTimeout(() => copyText(text), 300);
    },
    import: () => $('#importFile').click(),
    wipe: () => confirmBox('清空所有旅程和账单？不能恢复', () => { db.trips = []; save(); toast('已清空'); }, '清空'),
  };

  function toggleShare(i, id, forceOn) {
    const it = draft.items[i]; if (!it) return false;
    const k = it.shares.indexOf(id);
    if (k >= 0 && !forceOn) it.shares.splice(k, 1); else if (k < 0) it.shares.push(id); else return false;
    delete it.weights; dirty(); return true;
  }

  // ---- drag a name onto a dish (pointer events: works with touch and mouse); tap a name = paint mode ----
  let drag = null;
  document.addEventListener('pointerdown', (ev) => {
    const chip = ev.target.closest('[data-drag]'); if (!chip || !draft) return;
    drag = { id: chip.dataset.drag, x: ev.clientX, y: ev.clientY, moved: false, ghost: null, over: null };
    try { chip.setPointerCapture(ev.pointerId); } catch (e) {}
  });
  document.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 8) return;
    if (!drag.moved) { drag.moved = true; const g = document.createElement('div'); g.className = 'dragghost'; g.textContent = memberName(trip(), drag.id); document.body.appendChild(g); drag.ghost = g; }
    drag.ghost.style.left = ev.clientX + 'px'; drag.ghost.style.top = ev.clientY + 'px';
    drag.ghost.style.display = 'none'; const under = document.elementFromPoint(ev.clientX, ev.clientY); drag.ghost.style.display = '';
    const card = under && under.closest('[data-drop]');
    if (drag.over && drag.over !== card) drag.over.classList.remove('dropover');
    if (card) card.classList.add('dropover'); drag.over = card;
    if (ev.clientY < 70) scrollBy(0, -14); else if (ev.clientY > innerHeight - 70) scrollBy(0, 14);
    ev.preventDefault();
  });
  const endDrag = (ev) => {
    if (!drag) return; const d = drag; drag = null;
    if (d.ghost) d.ghost.remove();
    if (d.over) d.over.classList.remove('dropover');
    if (!d.moved) { ui.painter = ui.painter === d.id ? null : d.id; rerenderKeepScroll(); return; }
    if (d.over) { const i = +d.over.dataset.drop; if (toggleShare(i, d.id, true)) { rerenderKeepScroll(); toast(memberName(trip(), d.id) + ' → ' + (draft.items[i].name || '这道菜')); } }
  };
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', () => { if (drag) { if (drag.ghost) drag.ghost.remove(); if (drag.over) drag.over.classList.remove('dropover'); drag = null; } });
  // paint mode: tap a dish card to toggle the selected person
  app.addEventListener('click', (ev) => {
    if (!ui.painter || !draft) return;
    const card = ev.target.closest('[data-drop]'); if (!card) return;
    if (ev.target.closest('input,textarea,button,[data-act]')) return;
    toggleShare(+card.dataset.drop, ui.painter); rerenderKeepScroll();
  });

  function dirty() { if (draft) draft._dirty = true; }
  function rerenderKeepScroll() { const y = window.scrollY; const nl = $('#nlText'); if (draft && nl) draft._nl = nl.value; const res = $('#nlResult'); const resHtml = res ? res.innerHTML : ''; render(); if ($('#nlResult')) $('#nlResult').innerHTML = resHtml; window.scrollTo(0, y); }

  app.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]'); if (!el || el.tagName === 'SELECT') return;
    const fn = actions[el.dataset.act]; if (fn) { ev.preventDefault(); fn(el); }
  });
  app.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el.dataset.bind && draft) {
      const k = el.dataset.bind;
      if (k === 'baseTotal') draft.baseTotal = parseMoney(el.value);
      else if (k === 'tip') draft.tip = parseMoney(el.value) || 0;
      else draft[k] = el.value;
      dirty(); updateCalc();
    } else if (el.dataset.ibind && draft) {
      const it = draft.items[+el.dataset.i];
      if (el.dataset.ibind === 'price') it.price = parseMoney(el.value) || 0; else { it.name = el.value; el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }
      dirty(); updateCalc();
    } else if (el.dataset.sbind) { db.settings[el.dataset.sbind] = el.value; save(); }
    else if (el.id === 'nlText' && draft) draft._nl = el.value;
  });
  app.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.id === 'voiceLang') { db.settings.voiceLang = el.value; save(); }
    if (el.dataset.sbind) { db.settings[el.dataset.sbind] = el.value; save(); }
    if (el.id === 'fileCam' || el.id === 'fileGal') { const f = el.files && el.files[0]; el.value = ''; if (f) ocrFile(f); }
    if (el.id === 'importFile') {
      const f = el.files && el.files[0]; if (!f) return;
      f.text().then((txt) => { const j = JSON.parse(txt); const d = j.db || j; if (!Array.isArray(d.trips)) throw new Error('bad'); confirmBox(`导入 ${d.trips.length} 个旅程？会和现有数据合并`, () => { d.trips.forEach((t) => { const i = db.trips.findIndex((x) => x.id === t.id); if (i >= 0) db.trips[i] = t; else db.trips.push(t); }); save(); toast('已导入'); }); }).catch(() => toast('文件格式不对'));
    }
  });

  // ---------- receipt OCR ----------
  function ocrStatus(html) { const el = $('#ocrStatus'); if (el) el.innerHTML = html; }
  // The person holding the phone (who scans the receipt) is "me" and the default payer.
  function ensureMe(cb) {
    const t = trip(); if (meIdOf(t)) return cb();
    const known = db.settings.myName && t.members.find((m) => m.name === db.settings.myName);
    if (known) { known.isMe = true; save(); return cb(); }
    if (db.settings.myName) { const m = ensureMember(t, db.settings.myName); m.isMe = true; if (draft && !draft.participants.includes(m.id)) draft.participants.push(m.id); save(); return cb(); }
    promptBox('你叫什么？（拍小票的人默认是付款人）', '', (v) => {
      if (!v) return; db.settings.myName = v; const m = ensureMember(t, v); t.members.forEach((x) => (x.isMe = false)); m.isMe = true;
      if (draft && !draft.participants.includes(m.id)) draft.participants.push(m.id); save(); rerenderKeepScroll(); cb();
    }, '例如 刘率');
  }
  function startScan(kind) {
    if (NB && NB.scanReceipt) { ocrStatus('<div class="mute">正在打开' + (kind === 'camera' ? '相机' : '相册') + '…</div>'); NB.scanReceipt(kind); return; }
    $(kind === 'camera' ? '#fileCam' : '#fileGal').click();
  }
  window.__nativeOcr = (payload) => {
    const r = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (r.error) { ocrStatus('<div class="warn">' + esc(r.error) + '</div>'); return; }
    if (r.cancelled) { ocrStatus(''); return; }
    if (r.status) { ocrStatus('<div class="mute">' + esc(r.status) + '</div>'); return; }
    if (draft && r.image) draft.thumb = r.image;
    applyReceiptText(r.text || '');
  };

  function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src)); document.head.appendChild(s); }); }
  function fileToCanvas(file, maxW) {
    return new Promise((res, rej) => {
      const img = new Image(); img.onload = () => {
        const sc = Math.min(1, maxW / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(img.src); res(c);
      }; img.onerror = rej; img.src = URL.createObjectURL(file);
    });
  }
  function enhance(c) {
    const ctx = c.getContext('2d'), d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
    let mn = 255, mx = 0; const g = new Uint8ClampedArray(p.length / 4);
    for (let i = 0, j = 0; i < p.length; i += 4, j++) { const v = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; g[j] = v; if (v < mn) mn = v; if (v > mx) mx = v; }
    const span = Math.max(1, mx - mn);
    for (let i = 0, j = 0; i < p.length; i += 4, j++) { let v = ((g[j] - mn) * 255) / span; v = v < 128 ? v * 0.8 : Math.min(255, v * 1.1); p[i] = p[i + 1] = p[i + 2] = v; }
    ctx.putImageData(d, 0, 0); return c;
  }
  async function ocrFile(file) {
    try {
      const thumbC = await fileToCanvas(file, 700); if (draft) { draft.thumb = thumbC.toDataURL('image/jpeg', 0.55); }
      ocrStatus('<div class="mute">正在加载识别模型（第一次会比较慢）…</div><div class="progress"><div style="width:3%"></div></div>');
      if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
      const c = enhance(await fileToCanvas(file, 2200));
      const lang = db.settings.ocrLang || 'chi_sim+eng';
      const worker = await Tesseract.createWorker(lang.split('+'), 1, { logger: (m) => { const bar = $('#ocrStatus .progress>div'); if (bar && m.progress != null) bar.style.width = Math.round((m.status && m.status.includes('recogn') ? 50 + m.progress * 50 : m.progress * 50)) + '%'; const tx = $('#ocrStatus .mute'); if (tx && m.status) tx.textContent = (m.status.includes('recogn') ? '正在识别文字…' : '正在加载识别模型…'); } });
      await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '6' });
      const { data } = await worker.recognize(c); await worker.terminate();
      // Tesseract puts spaces between CJK chars; remove them
      const text = data.text.replace(/([一-龥])\s+(?=[一-龥])/g, '$1');
      applyReceiptText(text);
    } catch (err) {
      console.error(err);
      ocrStatus('<div class="warn">识别失败：' + esc(err.message || err) + '。可能是没联网下载不了识别模型，或者在不允许加载外部脚本的预览环境里。可以用“粘贴文字”或手动添加菜品。</div>');
      rerenderKeepScrollSafe();
    }
  }
  function rerenderKeepScrollSafe() { const s = $('#ocrStatus') ? $('#ocrStatus').innerHTML : ''; rerenderKeepScroll(); ocrStatus(s); }

  function applyReceiptText(text) {
    const r = C.parseReceiptText(text);
    if (!draft) return;
    const existing = draft.items.length;
    r.items.forEach((it) => draft.items.push({ id: uid(), name: it.name, price: it.price, qty: it.qty || 1, detail: it.detail || '', shares: [] }));
    if (r.total) draft.baseTotal = r.total;
    if (!draft.title && r.items.length) draft.title = '';
    dirty(); rerenderKeepScroll();
    let msg = `<div class="ok">识别到 ${r.items.length} 道菜${r.total ? '，总金额 ' + F(r.total) : ''}${r.tax ? '（税 ' + F(r.tax) + '）' : ''}${r.tip ? '（小费/服务费 ' + F(r.tip) + '）' : ''}${r.discount ? '（优惠 ' + F(r.discount) + '）' : ''}。${existing ? '已追加到原有菜品后面。' : ''}请核对一下，然后说一句或点名字指定谁吃了什么。</div>`;
    r.warnings.forEach((w) => (msg += `<div class="warn">${esc(w)}</div>`));
    msg += `<details><summary class="mute">查看识别出的原始文字</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(text)}</pre></details>`;
    ocrStatus(msg);
  }

  // ---------- voice ----------
  let voiceOn = false, rec = null, baseText = '';
  function voiceSupported() { return !!((NB && NB.startVoice) || window.SpeechRecognition || window.webkitSpeechRecognition); }
  function setNL(text) { const ta = $('#nlText'); if (ta) ta.value = text; if (draft) draft._nl = text; }
  function markMic() { const b = $('.mic'); if (b) b.classList.toggle('live', voiceOn); }
  function startVoice() {
    const ta = $('#nlText'); baseText = ta && ta.value ? ta.value.trim() + (ta.value.trim() ? '，' : '') : '';
    const lang = db.settings.voiceLang || 'zh-CN';
    if (NB && NB.startVoice) { voiceOn = true; markMic(); NB.startVoice(lang); return; }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return toast('不支持语音识别');
    rec = new SR(); rec.lang = lang; rec.continuous = true; rec.interimResults = true;
    let finalT = '';
    rec.onresult = (e) => { let interim = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) finalT += r[0].transcript; else interim += r[0].transcript; } setNL(baseText + finalT + interim); };
    rec.onerror = (e) => { toast(e.error === 'not-allowed' ? '没有麦克风权限' : '语音识别出错：' + e.error); };
    rec.onend = () => { voiceOn = false; markMic(); rec = null; if (finalT) doParse(); };
    try { rec.start(); voiceOn = true; markMic(); toast('开始说吧，说完再点一次'); } catch (e) { toast('无法启动语音：' + e.message); }
  }
  function stopVoice() { if (NB && NB.stopVoice && voiceOn) NB.stopVoice(); if (rec) try { rec.stop(); } catch (e) {} voiceOn = false; markMic(); }
  window.__nativeVoice = (payload) => {
    const r = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (r.error) { voiceOn = false; markMic(); toast(r.error); return; }
    if (r.text != null) setNL(baseText + r.text);
    if (r.final || r.listening === false) { voiceOn = false; markMic(); if (r.text) doParse(); }
  };

  // ---------- NL parse → preview → apply ----------
  function doParse() {
    const t = trip(), text = ($('#nlText') || {}).value || '';
    if (!text.trim()) return toast('先说一句或输入一段描述');
    draft._nl = text;
    parsed = C.parseUtterance(text, { members: t.members, me: meIdOf(t), items: draft.items });
    if (!meIdOf(t) && db.settings.myName) parsed.people = parsed.people.map((p) => (p === '我' ? db.settings.myName : p));
    const p = parsed;
    const pname = (x) => (x === '*' ? '大家' : x === '我' ? '我（先在成员里点自己设为“我”）' : x);
    const newPeople = p.people.filter((n) => !t.members.some((m) => m.name === n));
    let h = '<div class="card" style="background:var(--bg);margin:10px 0 0"><h3>理解结果</h3>';
    if (p.people.length) h += `<div>👥 人：${p.people.map((n) => esc(n) + (newPeople.includes(n) ? ' <span class="pill">新</span>' : '')).join('、')}</div>`;
    if (p.payer) h += `<div>💳 付款人：<b>${esc(p.payer)}</b></div>`;
    if (p.total) h += `<div>💰 总金额：${F(p.total)}</div>`;
    if (p.even) h += '<div>➗ 平分</div>';
    p.assignments.forEach((a) => (h += `<div>🍽️ ${esc(a.itemName)} ← ${a.people.map((x) => esc(pname(x))).join('、')}${a.score < 0.8 ? ` <span class="pill">听到“${esc(a.phrase)}”</span>` : ''}</div>`));
    p.newItems.forEach((a) => (h += `<div>➕ 新菜品 ${esc(a.name)}${a.price ? ' ' + F(a.price) : ''} ← ${a.people.map((x) => esc(pname(x))).join('、')}</div>`));
    if (!p.people.length && !p.payer && !p.assignments.length && !p.newItems.length && !p.even && !p.total) h += '<div class="warn">没听懂。试试“名字 + 吃了/点了 + 菜名”，“谁付的”，或“大家平分”。</div>';
    else h += '<button class="pri" style="width:100%;margin-top:10px" data-act="applyNL">应用到这笔账单</button>';
    h += '</div>';
    $('#nlResult').innerHTML = h;
  }
  function applyParse() {
    const t = trip(), p = parsed, e = draft; if (!p) return;
    const idOf = (name) => { if (name === '我') { const me = meIdOf(t); if (me) return me; const m = ensureMember(t, db.settings.myName || '我'); m.isMe = true; return m.id; } return ensureMember(t, name).id; };
    p.people.forEach((n) => { const id = idOf(n); if (!e.participants.includes(id)) e.participants.push(id); });
    if (p.payer) e.payerId = idOf(p.payer);
    if (p.total) e.baseTotal = p.total;
    if (p.even) e.mode = 'even';
    const toIds = (arr) => (arr.includes('*') ? [] : arr.map(idOf));
    p.assignments.forEach((a) => { const it = e.items[a.itemIndex]; if (it) it.shares = toIds(a.people); });
    p.newItems.forEach((a) => e.items.push({ id: uid(), name: a.name, price: a.price || 0, shares: toIds(a.people) }));
    // ids added by participants
    [].concat(...p.assignments.map((a) => a.people), ...p.newItems.map((a) => a.people)).forEach((n) => { if (n !== '*') { const id = idOf(n); if (!e.participants.includes(id)) e.participants.push(id); } });
    if (!e.payerId && t.members.length) e.payerId = meIdOf(t) || t.members[0].id;
    touch(t); save(); dirty(); parsed = null;
    const zero = e.items.filter((it) => !it.price).length;
    rerenderKeepScroll(); $('#nlResult').innerHTML = '<div class="ok">已应用。' + (zero ? `有 ${zero} 道菜还没有价格，记得填上。` : '往下看每人应付。') + '</div>';
  }

  // =====================================================================
  // Online mode: host shows a QR code, friends open /j/CODE and tick what they had.
  // =====================================================================
  const serverBase = () => String(db.settings.server || (/^https?:$/.test(location.protocol) ? location.origin : '')).trim().replace(/\/+$/, '');
  async function apiCall(base, method, p, body, hostKey) {
    const headers = { 'Content-Type': 'application/json' }; if (hostKey) headers['X-Host-Key'] = hostKey;
    let res;
    try { res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { throw new Error('连不上服务器 ' + base + '（检查网络或服务器地址）'); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || ('服务器错误 ' + res.status));
    return j;
  }
  const joinLink = (base, code) => base + '/j/' + code;
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const Fc = (c, sess) => C.fmt(c, (sess && sess.bill.currency) || cur());

  // Amounts for an online session. Returns {shares:{pid:c}, itemFinal, total, itemSum, unclaimed:[names], perHead}
  function sessCompute(sess) {
    const b = sess.bill, pids = Object.keys(sess.claims);
    const itemSum = b.items.reduce((a, it) => a + it.price, 0);
    const total = (b.baseTotal != null ? b.baseTotal : itemSum) + (b.tip || 0);
    if (b.mode === 'even') {
      const parts = C.allocate(total, new Array(Math.max(b.headcount, pids.length, 1)).fill(1));
      const shares = {}; pids.forEach((p, i) => (shares[p] = parts[i]));
      return { shares, itemFinal: C.allocate(total, b.items.map((i) => i.price)), total, itemSum, unclaimed: [], perHead: parts[parts.length - 1] };
    }
    const items = b.items.map((it) => ({ name: it.name, price: it.price, shares: pids.filter((p) => sess.claims[p].itemIds.includes(it.id)) }));
    const itemFinal = C.allocate(total, b.items.map((i) => i.price));
    const unclaimedIdx = items.map((it, i) => (it.shares.length ? -1 : i)).filter((i) => i >= 0);
    const unclaimed = unclaimedIdx.map((i) => b.items[i].name);
    const settled = sess.locked || doneCount(sess) >= b.headcount;
    if (!settled && unclaimedIdx.length && pids.length) {
      // Still collecting: each person only pays for what they picked; unclaimed dishes stay unassigned for now.
      const claimed = items.filter((it) => it.shares.length);
      const claimedTotal = itemFinal.reduce((a, c, i) => a + (items[i].shares.length ? c : 0), 0);
      const r = C.computeExpense({ mode: 'items', total: claimedTotal, items: claimed, participants: pids }, pids);
      return { shares: r.shares, itemFinal, total, itemSum, unclaimed, pending: itemFinal.reduce((a, c, i) => a + (items[i].shares.length ? 0 : c), 0) };
    }
    const r = C.computeExpense({ mode: 'items', total, items, participants: pids }, pids);
    return { shares: r.shares, itemFinal: r.itemFinal, total, itemSum, unclaimed, pending: 0 };
  }
  const doneCount = (sess) => Object.values(sess.claims).filter((c) => c.done).length;

  let live = null; // {code, base, es, timer}
  function subscribe(base, code, onData) {
    unsubscribe();
    live = { code, base };
    const poll = () => apiCall(base, 'GET', '/api/s/' + code).then(onData).catch(() => {});
    try {
      const es = new EventSource(base + '/api/s/' + code + '/stream');
      es.onmessage = (ev) => { try { onData(JSON.parse(ev.data)); } catch (e) {} };
      es.onerror = () => { if (live && !live.timer) live.timer = setInterval(poll, 4000); };
      es.onopen = () => { if (live && live.timer) { clearInterval(live.timer); live.timer = null; } };
      live.es = es;
    } catch (e) { live.timer = setInterval(poll, 4000); }
    poll();
  }
  function unsubscribe() { if (live) { if (live.es) live.es.close(); if (live.timer) clearInterval(live.timer); live = null; } }

  function billFromDraft(t, e, extra) {
    return Object.assign({
      title: e.title || '账单', currency: cur(), mode: e.mode, baseTotal: e.baseTotal, tip: e.tip || 0, thumb: e.thumb || null,
      items: e.items.map((it) => ({ id: it.id, name: it.name, price: it.price, qty: it.qty || 1, detail: it.detail || '' })),
    }, extra || {});
  }
  function persistDraft() {
    const t = trip(), e = draft; if (!t || !e) return;
    if (!e.title) e.title = e.items.length ? e.items.slice(0, 2).map((x) => x.name).join('、') + (e.items.length > 2 ? '等' : '') : '账单';
    const clean = JSON.parse(JSON.stringify(e)); delete clean._new; delete clean._dirty; delete clean._nl; delete clean._payerTouched;
    const i = t.expenses.findIndex((x) => x.id === e.id);
    if (i >= 0) t.expenses[i] = clean; else t.expenses.push(clean);
    e._new = false; touch(t); save();
  }

  actions.shareOnline = () => ensureMe(() => {
    const t = trip(), e = draft, base = serverBase();
    if (!base) {
      modal(`<h2>需要一个联机服务器</h2><div class="mute">朋友要在自己手机上打开同一张账单，需要一个大家都能访问的地址。运行 <code>node server/server.js</code>（在电脑上或免费云主机上），然后把地址填到这里。</div><label class="f">服务器地址</label><input id="sv" placeholder="https://your-app.onrender.com 或 http://192.168.1.5:8787" value="${esc(db.settings.server || '')}"><div class="row" style="justify-content:flex-end;margin-top:12px"><button data-m="no">取消</button><button class="pri" data-m="yes">保存并继续</button></div>`, (m) => {
        m.querySelector('[data-m=no]').onclick = closeModal;
        m.querySelector('[data-m=yes]').onclick = () => { db.settings.server = m.querySelector('#sv').value.trim(); save(); closeModal(); if (serverBase()) actions.shareOnline(); };
      });
      return;
    }
    if (e.mode === 'items' && !e.items.length) return toast('先拍小票或添加菜品，朋友才有东西可选');
    let n = Math.max(e.participants.length, 2);
    const me = meIdOf(t); let payer = e.payerId || me;
    const payerChips = () => t.members.map((m) => `<span class="chip ${m.id === payer ? 'on' : ''}" data-p="${m.id}">${esc(m.name)}${m.isMe ? '（我）' : ''}</span>`).join('');
    modal(`<h2>让大家自己选</h2>
      <label class="f">一共几个人一起消费（包括你）</label>
      <div class="row nw"><button data-m="minus" style="width:48px">−</button><b id="hc" class="big" style="width:60px;text-align:center">${n}</b><button data-m="plus" style="width:48px">＋</button><span class="mute grow">填满这么多人才算完成</span></div>
      <label class="f">付款人（默认是拍小票的你）</label><div class="chips" id="pc">${payerChips()}</div>
      <label class="f">收款方式（可选，会显示给朋友）</label><input id="pi" placeholder="例如：Venmo @frank-liu / Zelle 手机号 / 微信" value="${esc(db.settings.payInfo || '')}">
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button data-m="no">取消</button><button class="pri" data-m="yes">生成二维码</button></div>`, (m) => {
      m.querySelector('[data-m=minus]').onclick = () => { n = Math.max(1, n - 1); m.querySelector('#hc').textContent = n; };
      m.querySelector('[data-m=plus]').onclick = () => { n = Math.min(100, n + 1); m.querySelector('#hc').textContent = n; };
      m.querySelector('#pc').onclick = (ev) => { const c = ev.target.closest('[data-p]'); if (c) { payer = c.dataset.p; m.querySelector('#pc').innerHTML = payerChips(); } };
      m.querySelector('[data-m=no]').onclick = closeModal;
      m.querySelector('[data-m=yes]').onclick = async (ev) => {
        ev.target.disabled = true; ev.target.textContent = '创建中…';
        const payInfo = m.querySelector('#pi').value.trim(); db.settings.payInfo = payInfo;
        try {
          e.payerId = payer;
          const r = await apiCall(base, 'POST', '/api/s', { bill: billFromDraft(t, e, { payerName: memberName(t, payer), payInfo, headcount: n }) });
          const meId = meIdOf(t), pid = 'h' + uid(), secret = uid() + uid();
          const mine = e.items.filter((it) => it.shares.includes(meId)).map((it) => it.id);
          await apiCall(base, 'POST', '/api/s/' + r.code + '/claim', { pid, secret, name: memberName(t, meId), itemIds: mine, done: false }, r.hostKey);
          e.online = { code: r.code, hostKey: r.hostKey, base, pid, secret };
          persistDraft(); closeModal();
          go({ name: 'host', tripId: view.tripId });
        } catch (err) { ev.target.disabled = false; ev.target.textContent = '生成二维码'; toast(err.message); }
      };
    });
  });

  actions.openHost = async () => {
    const t = trip(), e = draft, o = e.online;
    try { // push latest items / totals in case the bill was edited after sharing
      await apiCall(o.base, 'PUT', '/api/s/' + o.code, { bill: billFromDraft(t, e, { payerName: memberName(t, e.payerId) }) }, o.hostKey);
    } catch (err) { toast(err.message); }
    go({ name: 'host', tripId: view.tripId });
  };

  // ---------- host screen ----------
  let hostSess = null;
  function renderHost() {
    const e = draft, o = e.online, s = hostSess;
    if (!live || live.code !== o.code) subscribe(o.base, o.code, (d) => { hostSess = d; if (view.name === 'host') { const y = scrollY; app.innerHTML = renderHost(); scrollTo(0, y); } });
    const link = joinLink(o.base, o.code);
    let h = `<header class="top"><button class="ghost" data-act="back">←</button><h1>大家一起选 · ${esc(o.code)}</h1></header>
    <div class="card" style="text-align:center"><div class="qr" style="display:inline-block;background:#fff;padding:8px;border-radius:12px">${window.QRSvg ? window.QRSvg(link, 240) : ''}</div>
      <div class="mute" style="word-break:break-all;margin-top:6px">${esc(link)}</div>
      <div class="row" style="justify-content:center;margin-top:8px"><button class="sm" data-act="copyLink">复制链接</button></div>
      <div class="mute" style="margin-top:6px">朋友用手机相机扫码，不用装 App</div></div>`;
    if (!s) return h + '<div class="card mute">连接中…</div>';
    const b = s.bill, r = sessCompute(s), claims = Object.entries(s.claims), done = doneCount(s);
    const pct = Math.min(100, Math.round((done / b.headcount) * 100));
    h += `<div class="card"><div class="row nw"><div class="grow"><div class="mute">已完成</div><div class="big">${done} / ${b.headcount}</div></div>
      <div class="row nw"><button class="sm" data-act="hc" data-v="-1">−</button><span class="mute">人数</span><button class="sm" data-act="hc" data-v="1">＋</button></div></div>
      <div class="progress"><div style="width:${pct}%"></div></div>
      <div class="mute">${esc(b.title)} · 实付 ${Fc(r.total, s)} · ${esc(b.payerName)} 付款${b.mode === 'even' ? ' · 平分（每人 ' + Fc(r.perHead, s) + '）' : ''}</div>
      ${claims.length < b.headcount ? `<div class="mute">还有 ${b.headcount - claims.length} 人没扫码</div>` : ''}
      ${r.unclaimed.length ? `<div class="warn">还没人选：${r.unclaimed.map(esc).join('、')}${r.pending ? '（' + Fc(r.pending, s) + '，全员完成或锁定后会由大家平摊）' : '（已由大家平摊）'}</div>` : ''}
      ${s.locked ? '<div class="ok">🔒 已锁定，朋友不能再改</div>' : ''}</div>
    <div class="card"><h3>每个人</h3>${claims.length ? claims.map(([pid, c]) => `<div class="item"><div class="row nw"><b class="grow">${c.done ? '✅' : '⏳'} ${esc(c.name)}${c.isHost ? ' <span class="pill">你</span>' : ''}${c.name === b.payerName ? ' <span class="pill">付款人</span>' : ''}</b><b class="money">${Fc(r.shares[pid] || 0, s)}</b>${c.isHost ? '' : `<button class="ghost sm" data-act="kick" data-id="${esc(pid)}">✕</button>`}</div>
      <div class="mute">${b.mode === 'even' ? (c.done ? '已确认' : '还没确认') : c.itemIds.length ? c.itemIds.map((id) => esc((b.items.find((i) => i.id === id) || {}).name || '')).join('、') : (c.done ? '什么都没选' : '正在选…')}</div></div>`).join('') : '<div class="mute">还没有人加入</div>'}
      <button style="width:100%;margin-top:10px" data-act="hostPick">${b.mode === 'even' ? '我确认' : '选我吃了什么'}</button></div>
    <div class="row"><button class="grow" data-act="lock">${s.locked ? '🔓 解锁' : '🔒 锁定'}</button><button class="pri grow" data-act="syncBack">同步到账单</button></div>`;
    return h;
  }
  const hostPut = (body) => { const o = draft.online; return apiCall(o.base, 'PUT', '/api/s/' + o.code, body, o.hostKey).then((d) => { hostSess = d; render(); }).catch((err) => toast(err.message)); };
  actions.copyLink = () => copyText(joinLink(draft.online.base, draft.online.code));
  actions.hc = (el) => { if (!hostSess) return; hostPut({ bill: { headcount: Math.max(1, hostSess.bill.headcount + +el.dataset.v) } }); };
  actions.lock = () => hostSess && hostPut({ locked: !hostSess.locked });
  actions.kick = (el) => confirmBox('把 ' + (hostSess.claims[el.dataset.id] || {}).name + ' 移出？', () => hostPut({ removeClaim: el.dataset.id }), '移出');
  actions.hostPick = () => {
    const s = hostSess, o = draft.online; if (!s) return;
    const mineC = s.claims[o.pid] || { itemIds: [], name: memberName(trip(), meIdOf(trip())) };
    const post = (ids) => apiCall(o.base, 'POST', '/api/s/' + o.code + '/claim', { pid: o.pid, secret: o.secret, name: mineC.name, itemIds: ids, done: true }, o.hostKey).then((d) => { hostSess = d; render(); }).catch((err) => toast(err.message));
    if (s.bill.mode === 'even') return post([]);
    const r = sessCompute(s);
    pickerModal('我吃了什么？', s.bill.items.map((it, i) => ({ id: it.id, name: (it.qty > 1 ? '×' + it.qty + ' ' : '') + it.name, detail: it.detail, price: it.price, final: r.itemFinal[i], checked: mineC.itemIds.includes(it.id),
      others: Object.entries(s.claims).filter(([p, c]) => p !== o.pid && c.itemIds.includes(it.id)).map(([, c]) => c.name) })), post);
  };
  actions.syncBack = () => {
    const s = hostSess, t = trip(), e = draft; if (!s) return;
    const go2 = () => {
      const idByPid = {};
      Object.entries(s.claims).forEach(([pid, c]) => { const m = c.isHost ? t.members.find((x) => x.id === meIdOf(t)) || ensureMember(t, c.name) : ensureMember(t, c.name); idByPid[pid] = m.id; });
      e.participants = Object.values(idByPid);
      const payer = t.members.find((m) => m.name === s.bill.payerName) || ensureMember(t, s.bill.payerName);
      e.payerId = payer.id; if (!e.participants.includes(payer.id)) e.participants.push(payer.id);
      e.mode = s.bill.mode;
      if (e.mode === 'items') e.items.forEach((it) => { it.shares = Object.keys(s.claims).filter((pid) => s.claims[pid].itemIds.includes(it.id)).map((pid) => idByPid[pid]); });
      persistDraft(); toast('已同步到账单'); back();
    };
    const missing = s.bill.headcount - doneCount(s);
    if (missing > 0) confirmBox(`还有 ${missing} 人没完成，先同步现在的结果？`, go2, '同步'); else go2();
  };

  // ---------- friend (join) screen ----------
  const J = { code: null, base: null, sess: null, me: null, picks: null, editing: true, err: null, busy: false };
  function initJoin(code) {
    J.code = code.toUpperCase(); J.base = serverBase();
    J.me = lsGet('sb.join.' + J.code, null) || { pid: 'p' + uid(), secret: uid() + uid() + uid(), name: lsGet('sb.myname', '') || db.settings.myName || '' };
    subscribe(J.base, J.code, (d) => {
      J.sess = d; J.err = null;
      const mine = d.claims[J.me.pid];
      if (J.picks === null) { J.picks = new Set(mine ? mine.itemIds : []); J.editing = !(mine && mine.done); }
      if (view.name === 'join') { const y = scrollY, a = document.activeElement && document.activeElement.id; app.innerHTML = renderJoin(); scrollTo(0, y); if (a && $('#' + a)) { const el = $('#' + a); el.focus(); if (el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); } }
    });
    apiCall(J.base, 'GET', '/api/s/' + J.code).catch((e) => { J.err = e.message; render(); });
  }
  function renderJoin() {
    const s = J.sess;
    let h = '<header class="top"><h1>🧾 一起分账</h1></header>';
    if (J.err && !s) return h + `<div class="warn">${esc(J.err)}</div>`;
    if (!s) return h + '<div class="card mute">加载中…</div>';
    const b = s.bill, done = doneCount(s), mine = s.claims[J.me.pid];
    // preview my share with my current (unsaved) picks
    const preview = JSON.parse(JSON.stringify(s));
    preview.claims[J.me.pid] = { name: J.me.name || '我', itemIds: [...J.picks], done: true };
    const r = sessCompute(preview), my = r.shares[J.me.pid] || 0;
    const isPayer = J.me.name && J.me.name === b.payerName;
    h += `<div class="card"><b style="font-size:17px">${esc(b.title)}</b><div class="mute">${esc(b.payerName)} 付款 · 实付 ${Fc(r.total, s)}${b.mode === 'even' ? ' · ' + b.headcount + ' 人平分' : ''}</div>
      <div class="row nw" style="margin-top:8px"><span class="grow mute">已完成 ${done} / ${b.headcount}</span></div><div class="progress"><div style="width:${Math.min(100, (done / b.headcount) * 100)}%"></div></div>
      ${b.thumb ? `<details><summary class="mute">看小票照片</summary><img class="thumb" src="${b.thumb}" alt="小票"></details>` : ''}</div>`;
    if (s.locked && !mine) return h + '<div class="warn">付款人已经锁定了这张账单。</div>';
    if (!J.editing && mine) {
      h += `<div class="card" style="text-align:center"><div class="mute">${s.locked ? '最终金额' : '你已提交 ✅'}</div>
        ${isPayer ? `<div class="big">你是付款人</div><div class="mute">等大家转给你，你自己的部分是 ${Fc(r.shares[J.me.pid] || 0, s)}</div>` : `<div class="mute" style="margin-top:6px">你需要转给 <b>${esc(b.payerName)}</b></div><div class="big money" style="font-size:36px">${Fc(r.shares[J.me.pid] || 0, s)}</div>`}
        ${b.payInfo && !isPayer ? `<div class="ok" style="margin-top:10px;word-break:break-all">收款方式：${esc(b.payInfo)}</div>` : ''}
        ${!s.locked && done < b.headcount ? '<div class="mute" style="margin-top:8px">其他人还在选，金额可能会小幅变化（比如有菜还没人认领）</div>' : ''}
        ${r.unclaimed.length ? `<div class="warn">还没人选：${r.unclaimed.map(esc).join('、')}${r.pending ? '。如果最后没人认领，会由大家平摊，你的金额会相应增加' : '，已由大家平摊'}</div>` : ''}
        ${s.locked ? '' : '<button style="margin-top:12px" data-act="jEdit">修改我的选择</button>'}</div>`;
      return h + whoList(s, r);
    }
    h += `<div class="card"><label class="f" style="margin-top:0">你的名字</label><input id="jname" value="${esc(J.me.name)}" placeholder="名字（别和别人重复）" autocomplete="nickname">
      ${b.payerName && !Object.values(s.claims).some((c) => c.name === b.payerName) && J.me.name !== b.payerName ? `<div class="chips" style="margin-top:6px"><span class="chip" data-act="jIsPayer">我就是 ${esc(b.payerName)}</span></div>` : ''}</div>`;
    if (b.mode === 'items') {
      h += `<div class="card"><h3>勾选你吃了的（和别人分的也勾上）</h3>${b.items.map((it, i) => {
        const others = Object.entries(s.claims).filter(([p, c]) => p !== J.me.pid && c.itemIds.includes(it.id)).map(([, c]) => c.name);
        return `<label class="listrow" style="cursor:pointer"><input type="checkbox" data-jitem="${esc(it.id)}" style="width:22px;height:22px;flex:none" ${J.picks.has(it.id) ? 'checked' : ''}><div class="grow" style="min-width:0;word-break:break-word"><b>${it.qty > 1 ? '×' + it.qty + ' ' : ''}${esc(it.name || '未命名')}</b>${it.detail ? `<div class="idetail">${esc(it.detail)}</div>` : ''}${others.length ? `<div class="mute">${esc(others.join('、'))} 也选了</div>` : ''}</div><span class="money">${Fc(r.itemFinal[i] || 0, s)}</span></label>`;
      }).join('')}</div>`;
    }
    h += `<div class="card"><div class="row nw"><span class="grow">${b.mode === 'even' ? '每人' : '按现在的选择，你需要付'}</span><b class="money big">${Fc(my, s)}</b></div>
      ${b.mode === 'items' && r.total !== r.itemSum ? '<div class="mute">已经按比例算进税 / 服务费 / 小费</div>' : ''}
      ${r.pending ? `<div class="mute">只算你选的部分。还没人选的 ${Fc(r.pending, s)} 最后会由大家平摊。</div>` : ''}
      ${J.err ? `<div class="warn">${esc(J.err)}</div>` : ''}
      <button class="pri" style="width:100%;margin-top:10px" data-act="jDone" ${J.busy ? 'disabled' : ''}>${b.mode === 'even' ? '确认加入' : '选好了'}</button></div>`;
    return h + whoList(s, r);
  }
  function whoList(s, r) {
    const cl = Object.entries(s.claims);
    return `<div class="card"><h3>大家</h3>${cl.map(([p, c]) => `<div class="row nw item"><span class="grow">${c.done ? '✅' : '⏳'} ${esc(c.name)}${p === J.me.pid ? '（你）' : ''}</span><span class="money mute">${Fc(r.shares[p] || 0, s)}</span></div>`).join('')}${s.bill.headcount > cl.length ? `<div class="mute item">还差 ${s.bill.headcount - cl.length} 人</div>` : ''}</div>`;
  }
  let jSaveT = null;
  function jSave(done) {
    if (!J.me.name.trim()) { if (done) { J.err = '先填你的名字'; render(); } return Promise.resolve(); }
    lsSet('sb.join.' + J.code, J.me); lsSet('sb.myname', J.me.name);
    J.busy = !!done;
    return apiCall(J.base, 'POST', '/api/s/' + J.code + '/claim', { pid: J.me.pid, secret: J.me.secret, name: J.me.name.trim(), itemIds: [...J.picks], done: !!done })
      .then((d) => { J.sess = d; J.err = null; J.busy = false; if (done) J.editing = false; render(); })
      .catch((err) => { J.err = err.message; J.busy = false; render(); });
  }
  actions.jDone = () => {
    const b = J.sess.bill;
    if (b.mode === 'items' && !J.picks.size) return confirmBox('一个都没选？', () => jSave(true), '确定');
    jSave(true);
  };
  actions.jEdit = () => { J.editing = true; render(); };
  actions.jIsPayer = () => { J.me.name = J.sess.bill.payerName; render(); };
  app.addEventListener('change', (ev) => {
    const id = ev.target.dataset && ev.target.dataset.jitem; if (!id) return;
    if (ev.target.checked) J.picks.add(id); else J.picks.delete(id);
    render(); clearTimeout(jSaveT); jSaveT = setTimeout(() => jSave(false), 600); // autosave picks (not marked done)
  });
  app.addEventListener('input', (ev) => { if (ev.target.id === 'jname') { J.me.name = ev.target.value; clearTimeout(jSaveT); } });
  // join links: https://server/j/CODE (or #join-CODE)
  const jm = location.pathname.match(/\/j\/([A-Za-z0-9]{4,10})/) || location.hash.match(/^#join-([A-Za-z0-9]{4,10})/);
  if (jm) { view = { name: 'join' }; initJoin(jm[1]); }
  render();
  window.__splitbill = { db: () => db, actions };
})();
