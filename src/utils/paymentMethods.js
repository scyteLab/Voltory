/**
 * Human-readable labels for payment_method values stored in the orders table.
 * Falls back to a title-cased version of the raw value for unmapped methods.
 */
export const PAYMENT_METHOD_LABELS = {
  card: "Card",
  transfer: "Bank Transfer",        // storefront transfer, paid through Paystack
  ussd: "USSD",
  paystack: "Paystack",
  pod: "Pay on Delivery",
  pay_on_delivery: "Pay on Delivery",
  bank_transfer: "Bank Transfer",   // direct transfer to NAVEN's bank account
  cash: "Cash",
  pos: "POS Payment",
};

/**
 * Case-insensitive label lookup ("bank_transfer", "BANK_TRANSFER" and
 * "Bank Transfer" all match). `overrides` replaces labels for one surface.
 */
export function paymentMethodLabel(value, overrides = {}) {
  if (!value) return "—";
  const key = String(value).trim().toLowerCase().replace(/\s+/g, "_");
  return overrides[key] || PAYMENT_METHOD_LABELS[key] ||
    key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
