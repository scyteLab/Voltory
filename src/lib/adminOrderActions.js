import { supabase } from "./supabaseClient.js";

const ENDPOINT = "/.netlify/functions/admin-order-payment";

/**
 * Admin update to an order's payment fields and delivery fee (GM only).
 *
 * Goes through the admin-order-payment Netlify function: the database
 * guard silently ignores 'paid' and amount changes sent straight from
 * the browser. The function recalculates the total and confirms a
 * pending_payment order when it is marked paid.
 *
 * Resolves { ok: true, order } or { ok: false, error }.
 */
export async function updateOrderPayment(orderId, { payment_status, payment_method, delivery_fee }) {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return { ok: false, error: "Not signed in." };
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId, payment_status, payment_method, delivery_fee: Number(delivery_fee) || 0 }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok !== true || !json.order) {
      return { ok: false, error: json.error || `Request failed (HTTP ${res.status}).` };
    }
    return { ok: true, order: json.order };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}
