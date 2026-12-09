// Payment confirmation endpoints for Razorpay (see lib/gate.js).
import { HttpError, readJson, readBody } from '../lib/http.js';

export default function pay(r, { gate }) {
  r.get('/api/pay/config', null, () => gate.publicConfig());

  // The browser hands back Razorpay's signature after paying. We check it, then ask Razorpay directly before placing the order.
  r.post('/api/pay/verify', 'student', async ({ req, user }) => {
    const b = await readJson(req);
    const orderId = String(b.razorpay_order_id || ''), payId = String(b.razorpay_payment_id || '');
    const p = gate.pendingByOrder(orderId);
    if (!p || p.userId !== user.id) throw new HttpError(404, 'PAY_UNKNOWN', 'We couldn’t find that payment.');
    if (!gate.verifyPaymentSignature(orderId, payId, String(b.razorpay_signature || ''))) throw new HttpError(400, 'PAY_SIGNATURE', 'We couldn’t verify that payment.');
    return gate.finalize(p, payId);
  });

  // Razorpay calls this by itself. Signed over the exact raw body, with the webhook secret (not the API secret).
  r.post('/api/pay/webhook', null, async ({ req }) => {
    const raw = await readBody(req, 200_000);
    if (!gate.verifyWebhook(raw, String(req.headers['x-razorpay-signature'] || ''))) throw new HttpError(400, 'BAD_SIGNATURE', 'Bad signature.');
    let ev; try { ev = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'BAD_JSON', 'Bad JSON.'); }
    if (ev.event === 'payment.captured' || ev.event === 'order.paid') {
      const pe = ev.payload?.payment?.entity; const p = pe && gate.pendingByOrder(pe.order_id);
      if (p && p.status === 'CREATED') gate.finalize(p, pe.id).catch(() => {});
    }
    return { ok: true };
  });
  return { topics: () => false };
}
