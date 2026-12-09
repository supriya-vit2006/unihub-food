// Staff and admin: sign-in with staff ID + password, and the admin's tools.
import { HttpError, readJson, need, clientIp, limiter } from '../lib/http.js';
import { hashPassword, checkPassword, passwordProblem, randomPassword } from '../lib/password.js';

export default function staffRoutes(r, { store, places, setStaffSession, clearStaffSession }) {
  const tries = limiter(15 * 60e3, 10);
  const out = (s) => ({ id: s.id, username: s.username, name: s.name, role: s.role, place: s.place, placeName: placeName(s), createdAt: s.createdAt });
  const placeName = (s) => (s.role === 'canteen' ? store.get('canteens', s.place)?.name : 'Everything') || s.place;

  // The canteens and shops to pick from on the owner sign-in screens (names only).
  r.get('/api/staff/places', null, () => ({
    canteen: store.list('canteens').map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)),
  }));

  // Owners sign in by picking their canteen or shop and typing its password; the admin uses a staff ID.
  r.post('/api/staff/login', null, async ({ req, res }) => {
    if (!tries(clientIp(req))) throw new HttpError(429, 'RATE_LIMIT', 'Too many sign-in attempts. Wait 15 minutes and try again.');
    const b = await readJson(req);
    let s;
    if (b.place) {
      const role = need.oneOf(b.expect, 'Kind of place', ['canteen']);
      s = store.list('staff', (x) => x.role === role && x.place === b.place).find((x) => checkPassword(b.password, x.hash));
      if (!s) throw new HttpError(401, 'WRONG', `That password isn’t right for ${store.get('canteens', b.place)?.name || 'this canteen'}.`);
    } else {
      const username = String(b.username || '').trim().toLowerCase();
      s = store.list('staff', (x) => x.username === username)[0];
      if (!s || !checkPassword(b.password, s.hash)) throw new HttpError(401, 'WRONG', 'That staff ID or password isn’t right.');
    }
    if (b.expect && b.expect !== s.role && s.role !== 'admin') throw new HttpError(403, 'WRONG_ROLE', 'This is a canteen login. Use it on the Food staff page.');
    setStaffSession(req, res, s);
    return { staff: out(s) };
  });
  r.post('/api/staff/logout', null, ({ req, res }) => { clearStaffSession(req, res); return { ok: true }; });
  r.get('/api/staff/me', 'staff', ({ staff }) => ({ staff: out(staff) }));
  r.post('/api/staff/password', 'staff', async ({ req, staff }) => {
    const b = await readJson(req);
    if (!checkPassword(b.current, staff.hash)) throw new HttpError(400, 'WRONG', 'Your current password isn’t right.');
    const p = passwordProblem(b.next); if (p) throw new HttpError(400, 'WEAK', p);
    store.patch('staff', staff.id, { hash: hashPassword(b.next) }); return { ok: true };
  });

  // ---------- admin ----------
  r.get('/api/admin/overview', 'admin', () => ({
    counts: {
      students: store.userCount(),
      staff: store.count('staff'), canteens: store.count('canteens'),
      foodOrders: store.list('canteens').reduce((n, c) => n + places.get('food', c.id).count('orders'), 0),
    },
    places: { canteen: store.list('canteens').map((c) => ({ id: c.id, name: c.name })) },
  }));

  r.get('/api/admin/staff', 'admin', () => ({ staff: store.list('staff').sort((a, b) => a.role.localeCompare(b.role) || a.username.localeCompare(b.username)).map(out) }));

  r.post('/api/admin/staff', 'admin', async ({ req }) => {
    const b = await readJson(req);
    const username = need.str(b.username, 'Staff ID', { min: 3, max: 30 }).toLowerCase();
    if (!/^[a-z0-9._-]+$/.test(username)) throw new HttpError(400, 'INVALID', 'Staff ID can use letters, numbers, dots, dashes and underscores.');
    if (store.list('staff', (x) => x.username === username).length) throw new HttpError(409, 'TAKEN', 'That staff ID is already in use.');
    const role = need.oneOf(b.role, 'Role', ['admin', 'canteen']);
    const place = role === 'admin' ? '' : need.str(b.place, 'Canteen or shop');
    if (role === 'canteen' && !store.get('canteens', place)) throw new HttpError(400, 'INVALID', 'Pick a canteen.');
    const password = b.password ? String(b.password) : randomPassword();
    const p = passwordProblem(password); if (p) throw new HttpError(400, 'WEAK', p);
    const s = store.put('staff', { username, name: need.str(b.name || username, 'Name', { max: 60 }), role, place, hash: hashPassword(password) });
    return { staff: out(s), password };
  });

  r.post('/api/admin/staff/:id/reset', 'admin', ({ params }) => {
    const s = store.get('staff', params.id); if (!s) throw new HttpError(404, 'NOT_FOUND', 'Staff account not found.');
    const password = randomPassword(); store.patch('staff', s.id, { hash: hashPassword(password) });
    return { password };
  });

  r.del('/api/admin/staff/:id', 'admin', ({ params, staff }) => {
    if (params.id === staff.id) throw new HttpError(400, 'SELF', 'You can’t delete the account you’re signed in with.');
    const s = store.get('staff', params.id); if (!s) throw new HttpError(404, 'NOT_FOUND', 'Staff account not found.');
    if (s.role === 'admin' && store.list('staff', (x) => x.role === 'admin').length <= 1) throw new HttpError(400, 'LAST_ADMIN', 'Keep at least one admin.');
    store.remove('staff', s.id); return { ok: true };
  });

  r.post('/api/admin/canteens', 'admin', async ({ req }) => {
    const b = await readJson(req);
    const name = need.str(b.name, 'Canteen name', { max: 40 });
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!id || store.get('canteens', id)) throw new HttpError(409, 'TAKEN', 'A canteen with that name already exists.');
    const prefix = (String(b.prefix || name[0]).toUpperCase().match(/[A-Z]/) || ['C'])[0];
    return { canteen: store.put('canteens', { id, name, place: String(b.place || '').trim().slice(0, 60), prefix, open: true, upi: '' }) };
  });

  return { topics: () => false };
}
