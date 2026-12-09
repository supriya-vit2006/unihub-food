// Real payments through Razorpay (test keys first). Demo mode stays when no keys are set.
// Flow: the server prices the order and creates a Razorpay order; nothing reaches the kitchen or print shop until
// the payment is confirmed (signature from the browser, signed webhook from Razorpay, or the safety-net reconcile job).
import crypto from 'node:crypto';
import { HttpError } from './http.js';
import { takePayment, refund as demoRefund } from './pay.js';

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const paise = (rupees) => Math.round(rupees * 100);

export function createGate({ store, env = process.env, log = console.log }) {
  const keyId = env.RAZORPAY_KEY_ID || '', secret = env.RAZORPAY_KEY_SECRET || '', hookSecret = env.RAZORPAY_WEBHOOK_SECRET || '';
  const on = !!(keyId && secret);
  const base = env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1';
  const auth = 'Basic ' + Buffer.from(`${keyId}:${secret}`).toString('base64');
  const finalizers = {}, inflight = new Map();

  async function rzp(method, path, body) {
    const res = await fetch(base + path, { method, headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j?.error?.description || `Razorpay error ${res.status}`);
    return j;
  }

  // Ask Razorpay (not the browser) whether this payment really belongs to the order and is paid.
  async function confirm(p, paymentId) {
    let pay = await rzp('GET', `/payments/${encodeURIComponent(paymentId)}`);
    if (pay.order_id !== p.gwOrder || pay.amount !== paise(p.total)) throw new HttpError(400, 'PAY_MISMATCH', 'That payment doesn’t match this order.');
    if (pay.status === 'authorized') pay = await rzp('POST', `/payments/${pay.id}/capture`, { amount: pay.amount, currency: 'INR' });
    if (pay.status !== 'captured') throw new HttpError(402, 'PAY_PENDING', 'The payment isn’t complete yet.');
    return pay;
  }

  async function run(p, paymentId) {
    const pay = await confirm(p, paymentId);
    const paid = {
      status: 'PAID', method: String(pay.method || 'online').toUpperCase(), gateway: 'razorpay', ref: pay.id, orderRef: pay.order_id,
      phone: pay.contact ? `+91 ••••• ${String(pay.contact).slice(-5)}` : '', amount: p.total, payee: p.payee?.name || '', payeeUpi: p.payee?.upi || '', paidAt: new Date().toISOString(),
    };
    try {
      const result = await finalizers[p.kind](store.userById(p.userId), p.body, paid);
      store.patch('pendingPay', p.id, { status: 'DONE', result, paymentId: pay.id });
      return result;
    } catch (e) { // paid, but the order can't be placed any more (sold out, shop closed): give the money back
      try { await rzp('POST', `/payments/${pay.id}/refund`, { amount: pay.amount, speed: 'optimum' }); } catch (x) { log(`Refund failed for ${pay.id}: ${x.message}`); }
      store.patch('pendingPay', p.id, { status: 'REFUNDED', paymentId: pay.id, message: e.message });
      throw new HttpError(409, 'PAY_REFUNDED', `${e.message} Your payment is being refunded.`);
    }
  }

  return {
    on, keyId,
    publicConfig: () => (on ? { gateway: 'razorpay', keyId, test: keyId.startsWith('rzp_test_') } : { gateway: 'demo' }),
    register(kind, fn) { finalizers[kind] = fn; },
    // Demo: take the demo payment now. Razorpay: create a payment order and hand the browser a checkout to open.
    async charge(kind, user, body, total, payee) {
      if (!on) return takePayment(body.pay, total, payee);
      const p = store.put('pendingPay', { kind, userId: user.id, body, total, payee, status: 'CREATED' });
      const o = await rzp('POST', '/orders', { amount: paise(total), currency: 'INR', receipt: String(p.id).slice(0, 40), notes: { kind, user: user.id } });
      store.patch('pendingPay', p.id, { gwOrder: o.id });
      return { checkout: { keyId, orderId: o.id, amount: o.amount, currency: 'INR', payee: payee?.name || '' } };
    },
    // Safe to call many times (browser, webhook, reconcile): the order is placed once.
    finalize(p, paymentId) {
      if (p.status === 'DONE') return Promise.resolve(p.result);
      if (p.status === 'REFUNDED') return Promise.reject(new HttpError(409, 'PAY_REFUNDED', `${p.message || 'This order can’t be placed.'} Your payment is being refunded.`));
      if (!inflight.has(p.id)) inflight.set(p.id, run(p, paymentId).finally(() => inflight.delete(p.id)));
      return inflight.get(p.id);
    },
    verifyPaymentSignature: (orderId, paymentId, sig) => on && same(hmac(secret, `${orderId}|${paymentId}`), sig),
    verifyWebhook: (raw, sig) => !!hookSecret && same(hmac(hookSecret, raw), sig),
    hookReady: !!hookSecret,
    pendingByOrder: (gwOrder) => store.list('pendingPay', (x) => x.gwOrder === gwOrder)[0] || null,
    // Cancel/refund: demo flips the label; Razorpay sends the money back (partial amounts supported by the API too).
    refund(p, done) {
      if (!p || p.status !== 'PAID') return p;
      if (p.gateway !== 'razorpay') return demoRefund(p);
      const asking = { ...p, status: 'REFUNDING', refundAskedAt: new Date().toISOString() };
      rzp('POST', `/payments/${p.ref}/refund`, { amount: paise(p.amount), speed: 'optimum' })
        .then((r) => done?.({ ...asking, status: 'REFUNDED', refundId: r.id, refundedAt: new Date().toISOString() }))
        .catch((e) => { log(`Refund failed for ${p.ref}: ${e.message}`); done?.({ ...asking, status: 'REFUND_FAILED', refundError: e.message }); });
      return asking;
    },
    // Safety net: pays that Razorpay took but whose confirmation never reached us (phone died, server was down).
    async reconcile() {
      if (!on) return;
      const now = Date.now();
      for (const p of store.list('pendingPay', (x) => x.status === 'CREATED' && x.gwOrder)) {
        const age = now - new Date(p.createdAt).getTime();
        if (age > 2 * 3600e3) { store.remove('pendingPay', p.id); continue; }
        if (age < 30e3) continue;
        try {
          const list = await rzp('GET', `/orders/${p.gwOrder}/payments`);
          const hit = (list.items || []).find((x) => ['captured', 'authorized'].includes(x.status));
          if (hit) await this.finalize(p, hit.id).catch((e) => log(`Reconcile ${p.id}: ${e.message}`));
        } catch (e) { log(`Reconcile ${p.id}: ${e.message}`); }
      }
    },
  };
}
