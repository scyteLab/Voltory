import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Plus, Save, Trash2 } from "lucide-react";
import { useCatalog } from "../../context/CatalogContext.jsx";
import { usePermission } from "../../lib/permissions.js";
import { supabase } from "../../lib/supabaseClient.js";
import { adminToast } from "../../lib/adminToast.js";
import { generateOrderId } from "../../utils/orders.js";
import { naira } from "../../utils/format.js";
import { validateNgPhone } from "../../utils/phone.js";

/**
 * AdminOrderNew — admin creates an order from scratch for offline sales
 * (Instagram DM, WhatsApp, walk-in).
 *
 * The order is inserted as status 'confirmed' (so the team email fires)
 * with payment_status 'pending'; the database refuses 'paid' from a
 * browser. The GM then marks it Paid with the Edit Payment panel on the
 * order page once the money is in.
 *
 * Permission: orders.updateStatus (GM + Store).
 */

const newLine = () => ({ key: Math.random().toString(36).slice(2), sku: "", qty: 1, unitPrice: "" });
const lineTotal = (l) => (l.sku ? (Number(l.unitPrice) || 0) * (Number(l.qty) || 0) : 0);
const isWhole = (v, min) => String(v).trim() !== "" && Number.isInteger(Number(v)) && Number(v) >= min;

const controlStyle = { width: "100%", minWidth: 0, boxSizing: "border-box", padding: 8, border: "1px solid var(--adm-border)", borderRadius: 6, fontSize: 13 };

export default function AdminOrderNew() {
  const navigate = useNavigate();
  const canCreate = usePermission("orders.updateStatus");
  const canMarkPaid = usePermission("orders.cancel"); // same key as the Edit Payment panel
  const { products, bySku, loading: catalogLoading } = useCatalog();

  // Customer
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");

  // Address (optional)
  const [street, setStreet] = useState("");
  const [lga, setLga] = useState("");
  const [state, setState] = useState("Lagos");

  const [lines, setLines] = useState(() => [newLine()]);

  const [deliveryFee, setDeliveryFee] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState("bank_transfer");
  const [notes, setNotes] = useState("");

  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});

  const subtotal = lines.reduce((sum, l) => sum + lineTotal(l), 0);
  const grandTotal = subtotal + (Number(deliveryFee) || 0);
  const paidHint = canMarkPaid
    ? "use Edit Payment on the order page to mark it Paid"
    : "ask the GM to mark it Paid";

  function updateLine(idx, patch) {
    setLines((prev) => prev.map((l, i) => i === idx ? { ...l, ...patch } : l));
  }

  function validate() {
    const errs = {};
    if (!name.trim()) errs.name = "Customer name is required";
    const phoneRes = validateNgPhone(phone);
    if (!phoneRes.ok) errs.phone = phoneRes.error;

    // Untouched rows are ignored; anything half-filled is an error, so
    // the saved items always add up to the total shown.
    const filled = lines.filter((l) => l.sku || l.unitPrice !== "");
    if (filled.length === 0) {
      errs.lines = "Add at least one product.";
    } else if (filled.some((l) => !l.sku)) {
      errs.lines = "Pick a product for every row, or remove the row.";
    } else if (filled.some((l) => !isWhole(l.qty, 1) || !isWhole(l.unitPrice, 1))) {
      errs.lines = "Every product needs a whole-number quantity and a unit price in naira.";
    } else if (new Set(filled.map((l) => l.sku)).size !== filled.length) {
      errs.lines = "The same product is listed twice. Use one row and change the quantity.";
    }
    if (deliveryFee !== "" && !isWhole(deliveryFee, 0)) errs.deliveryFee = "Enter a whole number of naira, 0 or more";

    setErrors(errs);
    return { ok: Object.keys(errs).length === 0, phone: phoneRes.phone, items: filled };
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (saving) return;
    const v = validate();
    if (!v.ok) {
      adminToast.error("Please fix the highlighted fields.");
      return;
    }

    setSaving(true);
    try {
      const orderId = generateOrderId();
      const hasAddress = street.trim() || lga.trim();

      const { error: orderErr } = await supabase.from("orders").insert({
        id: orderId,
        created_at: new Date().toISOString(),
        status: "confirmed",
        customer_name: name.trim(),
        customer_phone: v.phone,
        customer_email: email.trim() || null,
        address: hasAddress ? { street: street.trim(), lga: lga.trim(), state: state.trim() } : {},
        payment_method: paymentMethod,
        payment_status: "pending",
        subtotal,
        discount: 0,
        delivery_fee: Number(deliveryFee) || 0,
        installation_fee: 0,
        total: grandTotal,
        notes: notes.trim() || null,
      });
      if (orderErr) throw new Error(orderErr.message);

      const { error: itemsErr } = await supabase.from("order_items").insert(v.items.map((l) => ({
        order_id: orderId,
        sku: l.sku,
        product_name: bySku(l.sku)?.name || l.sku,
        qty: Number(l.qty),
        unit_price: Number(l.unitPrice),
        line_total: lineTotal(l),
      })));
      if (itemsErr) {
        // Items can't be added later, so don't leave an empty order
        // behind (same as converting a WhatsApp quote).
        const { error: undoErr } = await supabase.from("orders").delete().eq("id", orderId);
        throw new Error(undoErr
          ? `${itemsErr.message}. An empty order ${orderId} was left behind; please cancel it.`
          : itemsErr.message);
      }

      adminToast.success(`Order ${orderId} created. Once payment is confirmed, ${paidHint}.`);
      navigate(`/admin/orders/${orderId}`);
    } catch (err) {
      adminToast.error("Couldn't create order: " + (err?.message || String(err)));
      setSaving(false);
    }
  }

  if (!canCreate) {
    return (
      <div className="adm-page">
        <div className="adm-empty">
          <b>Access denied</b>
          <p>Your role can't create orders. Ask the GM.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="adm-page">
      <header className="adm-page__head">
        <div>
          <Link to="/admin/orders" className="adm-orderdetail__back">
            <ArrowLeft size={13} /> Back to orders
          </Link>
          <h1 style={{ marginTop: 6 }}>New Order</h1>
          <p>Create an offline order for a customer who paid by bank transfer, cash or in person.</p>
        </div>
      </header>

      <form onSubmit={handleSubmit} noValidate style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 860 }}>
        {/* CUSTOMER */}
        <div className="adm-widget">
          <header><div><b>Customer</b></div></header>
          <div className="adm-widget__body" style={{ padding: 18, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
            <Field label="Full Name *" error={errors.name}>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Phone *" error={errors.phone}>
              <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="08012345678" />
            </Field>
            <Field label="Email (optional)">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="Street (optional)">
              <input type="text" value={street} onChange={(e) => setStreet(e.target.value)} />
            </Field>
            <Field label="LGA (optional)">
              <input type="text" value={lga} onChange={(e) => setLga(e.target.value)} />
            </Field>
            <Field label="State">
              <input type="text" value={state} onChange={(e) => setState(e.target.value)} />
            </Field>
          </div>
        </div>

        {/* LINE ITEMS */}
        <div className="adm-widget">
          <header><div><b>Products</b></div></header>
          <div className="adm-widget__body" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
            {errors.lines && <div role="alert" style={{ color: "#B91C1C", fontSize: 13 }}>{errors.lines}</div>}
            {lines.map((l, idx) => (
              <div key={l.key} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                  <select
                    aria-label="Product"
                    value={l.sku}
                    onChange={(e) => updateLine(idx, { sku: e.target.value, unitPrice: bySku(e.target.value)?.price ?? "" })}
                    style={controlStyle}
                  >
                    <option value="">{catalogLoading && !products.length ? "Loading products…" : "— pick product —"}</option>
                    {products.map((p) => (
                      <option key={p.sku} value={p.sku}>{p.sku} · {p.name}</option>
                    ))}
                  </select>
                </div>
                <div style={{ width: 70 }}>
                  <input
                    type="number" min="1" aria-label="Quantity" value={l.qty}
                    onChange={(e) => updateLine(idx, { qty: e.target.value })}
                    placeholder="Qty"
                    style={controlStyle}
                  />
                </div>
                <div style={{ width: 130 }}>
                  <input
                    type="number" min="1" aria-label="Unit price" value={l.unitPrice}
                    onChange={(e) => updateLine(idx, { unitPrice: e.target.value })}
                    placeholder="Unit price"
                    style={controlStyle}
                  />
                </div>
                <div style={{ width: 110, textAlign: "right", fontSize: 13, fontWeight: 600, color: "var(--adm-ink)" }}>
                  {naira(lineTotal(l))}
                </div>
                <button
                  type="button"
                  className="adm-icon-btn adm-icon-btn--sm"
                  aria-label="Remove product"
                  title="Remove product"
                  onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                  disabled={lines.length === 1}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            <button type="button" onClick={() => setLines((prev) => [...prev, newLine()])} className="adm-btn adm-btn--secondary" style={{ alignSelf: "flex-start" }}>
              <Plus size={14} /> Add product
            </button>
          </div>
        </div>

        {/* PAYMENT & TOTALS */}
        <div className="adm-widget">
          <header><div><b>Payment & Totals</b></div></header>
          <div className="adm-widget__body" style={{ padding: 18, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
            <Field label="Payment Method">
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                <option value="bank_transfer">Bank Transfer (direct)</option>
                <option value="cash">Cash</option>
                <option value="pos">POS Payment</option>
                <option value="transfer">Bank Transfer (Paystack)</option>
                <option value="card">Card (Paystack)</option>
                <option value="ussd">USSD (Paystack)</option>
                <option value="pod">Pay on Delivery</option>
              </select>
            </Field>
            <Field label="Delivery Fee (₦)" error={errors.deliveryFee}>
              <input type="number" min="0" step="100" value={deliveryFee} onChange={(e) => setDeliveryFee(e.target.value)} />
            </Field>
            <Field label="Internal Note (optional)" full>
              <textarea rows="2" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Instagram DM, customer paid UBA 2026-12-28" />
            </Field>
          </div>
          <div style={{ padding: 18, borderTop: "1px solid var(--adm-border)", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span>Subtotal</span><b>{naira(subtotal)}</b></div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
              <span>Delivery</span><b>{Number(deliveryFee) > 0 ? naira(deliveryFee) : "To be confirmed"}</b>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 18, fontWeight: 800, color: "var(--adm-ink)", marginTop: 4, borderTop: "2px solid var(--adm-border)", paddingTop: 8 }}>
              <span>TOTAL</span><span>{naira(grandTotal)}</span>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <Link to="/admin/orders" className="adm-btn adm-btn--secondary">Cancel</Link>
          <button type="submit" className="adm-btn adm-btn--primary" disabled={saving}>
            <Save size={14} />
            {saving ? "Creating…" : "Create Order"}
          </button>
        </div>

        <p style={{ fontSize: 12, color: "var(--adm-ink-3)", margin: 0, textAlign: "right" }}>
          The order is created with payment "Pending payment". Once payment is confirmed, {paidHint}.
        </p>
      </form>
    </div>
  );
}

function Field({ label, error, full, children }) {
  return (
    <label className={"adm-field" + (error ? " adm-field--err" : "")} style={{ gridColumn: full ? "1 / -1" : undefined }}>
      <span className="adm-field__label">{label}</span>
      {children}
      {error && <span className="adm-field__err">{error}</span>}
    </label>
  );
}
