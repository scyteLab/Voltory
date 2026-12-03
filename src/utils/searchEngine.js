import { getSnapshot } from "../lib/catalogSnapshot.js";

/**
 * Search engine — scored matching across product name, brand,
 * category label. Returns three result groups: products, categories,
 * brands. Replaced by Meilisearch / Postgres tsvector when the
 * backend lands; the shape of the result objects stays.
 */

/** Normalise: lowercase, collapse whitespace, strip diacritics. */
function norm(s) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

/** Tokenise a query into useful pieces. */
function tokens(q) {
  return norm(q).split(/\s+/).filter(Boolean);
}

/**
 * Score how well a product matches a query.
 * - 100: product name starts with the full query
 * -  85: product name contains the full query as a phrase
 * -  70 / 65 / 60: brand / sku / model contains the full query
 * -  55: product name contains every word (multi-word queries)
 * -  45: every word appears somewhere across all searchable fields
 * -  30: the full query is a substring anywhere
 * -  15: any word appears in the description
 * -   0: no match
 */
function scoreProduct(product, q, qTokens) {
  const name = norm(product.name);
  const brand = norm(product.brand);
  const model = norm(product.model || "");
  const sku = norm(product.sku);
  const description = norm(product.description || "");
  const category = norm(product.category || "");

  // Combined haystack — one big string containing everything searchable.
  // Used for the "every token appears somewhere" fallback so a query like
  // "midea inverter split" matches when words are spread across fields.
  const haystack = `${name} ${brand} ${model} ${sku} ${description} ${category}`;

  // Perfect tiers — exact phrase in name
  if (name.startsWith(q)) return 100;
  if (name.includes(q)) return 85;

  // Strong tiers — exact phrase in brand/sku/model
  if (brand.includes(q)) return 70;
  if (sku.includes(q)) return 65;
  if (model.includes(q)) return 60;

  // Decent — every word of query appears in name
  if (qTokens.length > 1 && qTokens.every((t) => name.includes(t))) return 55;

  // Multi-word across any field — query spread across name + brand + model + etc
  if (qTokens.length > 1 && qTokens.every((t) => haystack.includes(t))) return 45;

  // Single-word partial — query is a substring anywhere
  if (haystack.includes(q)) return 30;

  // Description — any token found
  if (qTokens.some((t) => description.includes(t))) return 15;

  return 0;
}

/**
 * Run a search and return three result groups. categoryScope (an
 * id from CATEGORIES) limits product matches to that category.
 */
export function search(query, { categoryScope = null, maxProducts = 6 } = {}) {
  const q = norm(query);
  if (!q) return { products: [], categories: [], brands: [], query };

  const qTokens = tokens(query);
  const { products: PRODUCTS, categories: CATEGORIES, brands: BRANDS } = getSnapshot();

  // Products
  const productHits = [];
  for (const p of PRODUCTS) {
    if (categoryScope && p.category !== categoryScope) continue;
    const score = scoreProduct(p, q, qTokens);
    if (score > 0) productHits.push({ product: p, score });
  }
  productHits.sort((a, b) => b.score - a.score || b.product.reviews - a.product.reviews);

  // Categories — match label
  const categoryHits = CATEGORIES.filter((c) => norm(c.label).includes(q));

  // Brands — match name
  const brandHits = BRANDS.filter((b) => norm(b.name).includes(q));

  return {
    products: productHits.slice(0, maxProducts).map((h) => h.product),
    categories: categoryHits,
    brands: brandHits,
    query: q,
    totalProductMatches: productHits.length,
  };
}

/** Build the URL for a search results page. */
export function searchUrl(query, categoryScope) {
  const sp = new URLSearchParams();
  if (query) sp.set("q", query);
  if (categoryScope) sp.set("category", categoryScope);
  return `/search?${sp.toString()}`;
}

/**
 * Boolean matcher — returns true if a product matches a query.
 * Case-insensitive, multi-word AND, searches across name + sku + brand + model + description.
 * Used by admin filters where scoring doesn't matter, only pass/fail.
 */
export function matchesQuery(product, query) {
  const q = norm(query);
  if (!q) return true;
  const qTokens = tokens(query);
  const haystack = [
    product.name,
    product.brand,
    product.model,
    product.sku,
    product.description,
    product.category,
  ].map(norm).join(" ");
  // Every token must appear SOMEWHERE in the combined haystack
  return qTokens.every((t) => haystack.includes(t));
}
