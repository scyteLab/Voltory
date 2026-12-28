/**
 * admin-order-payment  —  Netlify serverless function (GM only)
 *
 * Backs "Edit Payment & Delivery" on the admin order page. The
 * database guard (supabase/paystack_payment_guard.sql) silently drops
 * payment_status 'paid' and any amount change sent from a browser,
 * including a signed-in admin's, so these edits have to be made here
 * with the service role key. The caller must be an ACTIVE GM, the
 * same role that holds "orders.cancel" in src/config/permissions.js.
 *
 * Request:  POST, header Authorization: Bearer <supabase access token>
 *   { orderId, payment_status, payment_method, delivery_fee }
 * Response: { ok: true, order } or { ok: false, error }
 *
 * The total is always recalculated here from the stored amounts:
 *   subtotal − discount + delivery_fee + installation_fee
 * Marking a pending_payment order paid also confirms it.
 *
 * Env vars: SUPABASE_URL (or VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY.
 */
import { supabaseConfigured } from "./_shared/email.js";

const PAYMENT_STATUSES = new Set(["unpaid", "pending", "paid", "refunded", "failed"]);
const PAYMENT_METHODS = new Set(["card", "transfer", "ussd", "bank_transfer", "cash", "pos", "pod"]);
const ORDER_ID_RE = /^VLT-[A-Za-z0-9]+-[A-Za-z0-9]+$/;
const MAX_DELIVERY_FEE = 10_000_000;

const headers = { "Content-Type": "application/json" };
const reply = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function call(path, { method = "GET", body, bearer, prefer } = {}) {
  const base = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${bearer || key}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new HttpError(res.status, json?.message || json?.msg || `HTTP ${res.status}`);
  return json;
}

/** The caller, if their token is valid and they are an active GM. */
async function requireGM(event) {
  const auth = event.headers?.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) throw new HttpError(401, "Not signed in.");
  let user;
  try {
    user = await call("/auth/v1/user", { bearer: token });
  } catch {
    throw new HttpError(401, "Session expired. Sign in again.");
  }
  const rows = await call(`/rest/v1/admin_roles?user_id=eq.${user.id}&select=role,deactivated_at`);
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || row.role !== "gm" || row.deactivated_at) {
    throw new HttpError(403, "Only the GM can edit payment and delivery.");
  }
  return user;
}

export const handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { ok: false, error: "Method not allowed" });
  if (!supabaseConfigured()) {
    console.error("[admin-order-payment] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set");
    return reply(500, { ok: false, error: "Server not configured (Supabase service key missing)." });
  }
  if ((event.body || "").length > 2048) return reply(400, { ok: false, error: "Body too large" });

  let payload;
  try {
    payload = JSON.parse(event.body || "{}") || {};
  } catch {
    return reply(400, { ok: false, error: "Invalid JSON body" });
  }

  try {
    const gm = await requireGM(event);

    const { orderId, payment_status, payment_method } = payload;
    const deliveryFee = Number(payload.delivery_fee);
    if (typeof orderId !== "string" || !ORDER_ID_RE.test(orderId)) throw new HttpError(400, "Invalid order.");
    if (!PAYMENT_STATUSES.has(payment_status)) throw new HttpError(400, "Choose a payment status.");
    if (!Number.isInteger(deliveryFee) || deliveryFee < 0 || deliveryFee > MAX_DELIVERY_FEE) {
      throw new HttpError(400, "Enter the delivery fee as a whole number of naira, 0 or more.");
    }

    const id = encodeURIComponent(orderId);
    const rows = await call(`/rest/v1/orders?id=eq.${id}&select=*`);
    const current = Array.isArray(rows) ? rows[0] : null;
    if (!current) throw new HttpError(404, "Order not found.");
    // Older methods (e.g. pay_on_delivery) may be kept, not newly chosen.
    if (!PAYMENT_METHODS.has(payment_method) && payment_method !== current.payment_method) {
      throw new HttpError(400, "Choose a payment method.");
    }

    const patch = {
      payment_status,
      payment_method,
      delivery_fee: deliveryFee,
      total: (current.subtotal || 0) - (current.discount || 0) + deliveryFee + (current.installation_fee || 0),
    };
    if (payment_status === "paid" && current.status === "pending_payment") patch.status = "confirmed";

    // Only if nothing changed since we read it (e.g. Paystack just
    // confirmed the payment, or someone cancelled the order).
    const unchanged = current.updated_at
      ? `updated_at=eq.${encodeURIComponent(current.updated_at)}`
      : "updated_at=is.null";
    const updated = await call(`/rest/v1/orders?id=eq.${id}&${unchanged}&select=*`, {
      method: "PATCH", prefer: "return=representation", body: patch,
    });
    if (!Array.isArray(updated) || !updated.length) {
      throw new HttpError(409, "This order was just changed by someone else. Refresh and try again.");
    }

    console.log("[admin-order-payment] updated", {
      by: gm.id,
      orderId,
      from: {
        payment_status: current.payment_status, payment_method: current.payment_method,
        delivery_fee: current.delivery_fee, total: current.total, status: current.status,
      },
      to: patch,
    });
    return reply(200, { ok: true, order: updated[0] });
  } catch (err) {
    const status = err instanceof HttpError && err.status < 500 ? err.status : 502;
    if (status >= 500) console.error("[admin-order-payment] failed:", err.message);
    return reply(status, { ok: false, error: err.message || "Request failed." });
  }
};
