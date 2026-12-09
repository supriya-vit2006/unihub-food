// Admin: staff accounts and canteens.
import { $, $$, esc, money, when, api, toast, bar, sheet, pill, staffGate, staffMenu } from '../hub/web/kit.js';

const actions = bar({ section: 'admin', title: 'Admin' });
staffGate({ expect: 'admin', title: 'Admin sign-in', onReady: start });

async function start(me) {
  if (me.role !== 'admin') { $('#app').innerHTML = '<p class="empty">This page is for UniHub admins. Your login is for a canteen.</p>'; return; }
  staffMenu(actions, me);
  const app = $('#app');
  let ov = await api('/api/admin/overview');
    app.innerHTML = `
    <section class="hero admin"><h2>UniHub admin</h2><p>Create staff logins and add canteens.</p></section>
    <div class="stats" id="counts" style="margin-top:14px"></div>
    <div id="today" style="margin-top:14px"></div>
    <div class="tabs" role="tablist" style="margin-top:16px">
      <button role="tab" aria-selected="true" data-tab="staff">Staff logins</button><button role="tab" aria-selected="false" data-tab="places">Canteens</button>
    </div>
    <section id="t-staff"></section><section id="t-places" hidden></section>`;

  const drawCounts = () => {
    const c = ov.counts;
    $('#counts').innerHTML = [['Students', c.students], ['Staff logins', c.staff], ['Food orders', c.foodOrders]]
      .map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('');
  };
  drawCounts();

  // Today at every canteen: orders, money taken, and how many are still waiting.
  const drawToday = async () => {
    let t; try { t = await api('/api/admin/today'); } catch { return; }
    const table = (title, rows, board) => `<div class="card"><h3 style="margin-bottom:8px">${title}</h3>
      <table class="today-t"><thead><tr><th scope="col">Place</th><th scope="col">Orders</th><th scope="col">Paid</th><th scope="col">Waiting</th><th scope="col"><span class="sr">Open</span></th></tr></thead>
      <tbody>${rows.map((r) => `<tr><th scope="row">${esc(r.name)} ${r.open ? '' : '<span class="pill bad">Closed</span>'}</th><td class="num">${r.orders}</td><td class="num">₹${r.revenue.toLocaleString('en-IN')}</td><td class="num">${r.waiting ? `<b style="color:var(--uh-warn)">${r.waiting}</b>` : '0'}</td><td><a class="link small" href="${board(r.id)}">Open</a></td></tr>`).join('')}
      <tr class="tot"><th scope="row">Total</th><td class="num">${rows.reduce((n, r) => n + r.orders, 0)}</td><td class="num">₹${rows.reduce((n, r) => n + r.revenue, 0).toLocaleString('en-IN')}</td><td class="num">${rows.reduce((n, r) => n + r.waiting, 0)}</td><td></td></tr></tbody></table></div>`;
    $('#today').innerHTML = `<div class="section-h" style="margin-top:0"><h2>Today</h2></div>
      <div class="cols2">${table('Canteens', t.canteens, (id) => `../food/staff.html?canteen=${encodeURIComponent(id)}`)}</div>`;
  };
  drawToday(); setInterval(drawToday, 60000);
  const refresh = async () => { ov = await api('/api/admin/overview'); drawCounts(); };
  const placeOptions = (role, sel) => ov.places.canteen.map((p) => `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const showPassword = (title, who, pw) => {
    const s = sheet({ title, body: `<p>Give these to <b>${esc(who.name)}</b>. The password is shown only once.</p>
      <div class="card"><p class="muted small">Staff ID</p><p class="token" style="font-size:24px">${esc(who.username)}</p><p class="muted small" style="margin-top:10px">Password</p><p class="token" style="font-size:24px;overflow-wrap:anywhere">${esc(pw)}</p></div>
      <p class="muted small">${who.role === 'admin' ? 'They sign in on the admin page with this staff ID.' : `They sign in at Food → Owner login by picking ${esc(who.placeName || "their place")} and typing this password.`} They can change it there.</p>`,
      foot: '<button class="btn ghost block" id="copy-pw">Copy staff ID and password</button><button class="btn primary block" id="pw-done">Done</button>' });
    s.el.querySelector('#copy-pw').addEventListener('click', () => { navigator.clipboard?.writeText(`Staff ID: ${who.username}\nPassword: ${pw}`).then(() => toast('Copied.'), () => toast('Copy was blocked. Write them down instead.')); });
    s.el.querySelector('#pw-done').addEventListener('click', s.close);
  };

  /* ----- staff ----- */
  async function loadStaff() {
    const { staff } = await api('/api/admin/staff');
    $('#t-staff').innerHTML = `<div class="row between" style="margin-bottom:10px"><p class="muted">Canteen logins see one canteen’s orders and menu.</p><button class="btn primary sm" id="new-staff">New staff login</button></div>
      <ul class="list">${staff.map((s) => `<li class="item"><div class="main"><b>${esc(s.name)}</b> <span class="pill">${s.role === 'admin' ? 'Admin' : 'Canteen'}</span>
        <div class="muted small">Staff ID: <b style="color:var(--uh-text)">${esc(s.username)}</b> · ${esc(s.placeName)}</div></div>
        <button class="btn ghost sm" data-reset="${s.id}" data-name="${esc(s.name)}" data-user="${esc(s.username)}" data-role="${s.role}">Reset password</button>
        ${s.id === me.id ? '' : `<button class="btn danger sm" data-del="${s.id}">Delete</button>`}</li>`).join('')}</ul>`;
    $('#new-staff').addEventListener('click', () => {
      const s = sheet({ title: 'New staff login', body: `<form novalidate>
        <div class="field"><label for="n-role">Role</label><select id="n-role"><option value="canteen">Canteen staff</option><option value="admin">Admin</option></select></div>
        <div class="field" id="n-place-f"><label for="n-place">Canteen</label><select id="n-place">${placeOptions('canteen')}</select></div>
        <div class="field"><label for="n-name">Name shown on the page</label><input id="n-name" maxlength="60" placeholder="KC evening counter"></div>
        <div class="field"><label for="n-user">Staff ID</label><input id="n-user" maxlength="30" autocapitalize="none" placeholder="kc.evening"></div>
        <div class="field"><label for="n-pw">Password (leave empty to generate one)</label><input id="n-pw" type="text" autocomplete="off"></div>
        <p class="err" id="n-err" role="alert"></p></form>`, foot: '<button class="btn primary block" id="n-save">Create login</button>' });
      $('#n-role').addEventListener('change', (e) => { $('#n-place-f').hidden = e.target.value === 'admin'; if (e.target.value !== 'admin') $('#n-place').innerHTML = placeOptions(e.target.value); });
      $('#n-save').addEventListener('click', async () => {
        try {
          const r = await api('/api/admin/staff', { method: 'POST', body: { role: $('#n-role').value, place: $('#n-place').value, name: $('#n-name').value, username: $('#n-user').value, password: $('#n-pw').value } });
          s.close(); showPassword('Staff login created', r.staff, r.password); loadStaff(); refresh();
        } catch (x) { $('#n-err').textContent = x.message; }
      });
    });
  }
  $('#t-staff').addEventListener('click', async (e) => {
    const rs = e.target.closest('[data-reset]'), dl = e.target.closest('[data-del]');
    if (rs) { if (!rs.dataset.sure) { rs.dataset.sure = '1'; rs.textContent = 'Tap again to reset'; return; }
      try { const { password } = await api(`/api/admin/staff/${rs.dataset.reset}/reset`, { method: 'POST' }); showPassword('New password', { name: rs.dataset.name, username: rs.dataset.user, role: rs.dataset.role }, password); loadStaff(); } catch (x) { toast(x.message); } }
    if (dl) { if (!dl.dataset.sure) { dl.dataset.sure = '1'; dl.textContent = 'Tap again to delete'; return; }
      try { await api(`/api/admin/staff/${dl.dataset.del}`, { method: 'DELETE' }); toast('Login deleted.'); loadStaff(); refresh(); } catch (x) { toast(x.message); } }
  });

  /* ----- canteens & shops ----- */
  function loadPlaces() {
    $('#t-places').innerHTML = `<div class="cols"><div class="stack">
      <div class="card"><h3 style="margin-bottom:8px">Canteens</h3><ul class="list">${ov.places.canteen.map((c) => `<li class="row between"><span>${esc(c.name)}</span><a class="btn ghost sm" href="../food/staff.html?canteen=${encodeURIComponent(c.id)}">Open board</a></li>`).join('')}</ul></div></div>
      <aside><form class="card" id="new-canteen" novalidate><h3 style="margin-bottom:10px">Add a canteen</h3>
        <div class="field"><label for="c-name">Name</label><input id="c-name" maxlength="40" placeholder="Gazebo"></div>
        <div class="field"><label for="c-place">Where it is (optional)</label><input id="c-place" maxlength="60" placeholder="Near SJT"></div>
        <div class="field"><label for="c-prefix">Token letter</label><input id="c-prefix" maxlength="1" placeholder="G" style="width:80px;text-transform:uppercase"></div>
        <p class="err" id="c-err" role="alert"></p><button class="btn primary block" type="submit">Add canteen</button>
        <p class="muted small" style="margin-top:8px">Then create a canteen staff login for it so its staff can add the menu.</p></form></aside></div>`;
    $('#new-canteen').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/api/admin/canteens', { method: 'POST', body: { name: $('#c-name').value, place: $('#c-place').value, prefix: $('#c-prefix').value } }); toast('Canteen added.'); await refresh(); loadPlaces(); }
      catch (x) { $('#c-err').textContent = x.message; }
    });
  }

  const loaders = { staff: loadStaff, places: loadPlaces };
  $$('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
    $$('.tabs [data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    for (const t of Object.keys(loaders)) $('#t-' + t).hidden = t !== b.dataset.tab;
    loaders[b.dataset.tab]();
  }));
  loadStaff();
}
