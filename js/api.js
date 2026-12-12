// Food search: built-in list, USDA FoodData Central, and Open Food Facts.
// Every result is turned into the same "food" shape:
// {
//   key, name, brand, source,
//   n: { cal, p, c, f, sf, chol, na, fib, sug }   // nutrients for ONE "base" amount
//   servings: [{ label, mult }]                    // mult = how many base amounts in this serving
// }
// For database foods the base amount is 100 g.

import { COMMON_FOODS } from "./foods.js";

const round1 = (x) => Math.round(x * 10) / 10;
const fmtG = (g) => (Number.isInteger(g) ? g : round1(g));

export function gramServings(defaultLabel, grams) {
  const list = [];
  if (defaultLabel && grams > 0) {
    list.push({ label: `${defaultLabel} (${fmtG(grams)} g)`, mult: grams / 100 });
  }
  list.push({ label: "100 g", mult: 1 });
  list.push({ label: "1 oz (28 g)", mult: 0.2835 });
  list.push({ label: "1 g", mult: 0.01 });
  return list;
}

// ---------- Built-in common foods ----------
const commonFoods = COMMON_FOODS.map(([name, cal, p, c, f, fib, sug, na, sLabel, sGrams]) => ({
  key: "common:" + name,
  name,
  brand: "",
  source: "common",
  n: { cal, p, c, f, fib, sug, na },
  servings: gramServings(sLabel, sGrams),
}));

function matches(name, tokens) {
  const words = name.toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean);
  return tokens.every((t) => words.some((w) => w.startsWith(t) || (t.length > 3 && w.startsWith(t.replace(/e?s$/, "")))));
}

export function tokenize(q) {
  return q.toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean);
}

export function searchFoodList(list, query, limit = 8) {
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  return list
    .filter((food) => matches(food.name + " " + (food.brand || ""), tokens))
    .sort((a, b) => {
      // Prefer names that start with the first word typed, then shorter names.
      const as = a.name.toLowerCase().startsWith(tokens[0]) ? 0 : 1;
      const bs = b.name.toLowerCase().startsWith(tokens[0]) ? 0 : 1;
      return as - bs || a.name.length - b.name.length;
    })
    .slice(0, limit);
}

export function searchCommon(query) {
  return searchFoodList(commonFoods, query);
}

// ---------- USDA FoodData Central ----------
// Free API. "DEMO_KEY" works but is limited to ~30 searches/hour per device;
// a free personal key (api.data.gov/signup) raises that to 1,000/hour.
const USDA_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";

function usdaNutrient(list, numbers) {
  for (const num of numbers) {
    const hit = list.find((x) => String(x.nutrientNumber) === num && x.value != null);
    if (hit) return { value: hit.value, unit: (hit.unitName || "").toUpperCase() };
  }
  return null;
}

export function normalizeUsda(item) {
  const list = item.foodNutrients || [];
  const get = (...nums) => {
    const v = usdaNutrient(list, nums);
    return v ? v.value : undefined;
  };
  let cal;
  const energy = usdaNutrient(list, ["208", "958", "957"]);
  if (energy && energy.unit !== "KJ") cal = energy.value;
  else {
    const kj = usdaNutrient(list, ["268"]);
    if (kj) cal = kj.value / 4.184;
    else if (energy) cal = energy.value / 4.184;
  }
  if (cal == null) return null;

  const n = {
    cal,
    p: get("203"),
    c: get("205"),
    f: get("204"),
    sf: get("606"),
    chol: get("601"),
    na: get("307"),
    fib: get("291"),
    sug: get("269", "539"),
  };

  // Serving options. Search results list nutrients per 100 g.
  const servings = [];
  const seen = new Set();
  for (const m of item.foodMeasures || []) {
    const label = m.disseminationText;
    if (!label || !m.gramWeight || label === "Quantity not specified" || seen.has(label)) continue;
    seen.add(label);
    servings.push({ label: `${label} (${fmtG(round1(m.gramWeight))} g)`, mult: m.gramWeight / 100 });
    if (servings.length >= 6) break;
  }
  if (!servings.length && item.servingSize && /^(g|grm|ml|mlt)$/i.test(item.servingSizeUnit || "")) {
    const unit = /^m/i.test(item.servingSizeUnit) ? "ml" : "g";
    const label = item.householdServingFullText ? `${item.householdServingFullText} (${fmtG(round1(item.servingSize))} ${unit})` : `1 serving (${fmtG(round1(item.servingSize))} ${unit})`;
    servings.push({ label, mult: item.servingSize / 100 });
  }
  servings.push(...gramServings());

  const brand = item.brandName || item.brandOwner || "";
  return {
    key: "usda:" + item.fdcId,
    name: prettyName(item.description || "Unknown food"),
    brand: prettyName(brand),
    source: "usda",
    n,
    servings,
  };
}

function prettyName(s) {
  // USDA branded names are often ALL CAPS.
  if (s && s === s.toUpperCase() && /[A-Z]/.test(s)) {
    return s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  }
  return s;
}

export async function searchUsda(query, apiKey, signal) {
  const params = new URLSearchParams({
    api_key: apiKey || "DEMO_KEY",
    query,
    pageSize: "20",
    dataType: "Survey (FNDDS),Foundation,SR Legacy,Branded",
  });
  const res = await fetch(`${USDA_URL}?${params}`, { signal });
  if (res.status === 429) throw new Error("rate-limit");
  if (!res.ok) throw new Error("USDA search failed (" + res.status + ")");
  const data = await res.json();
  return (data.foods || []).map(normalizeUsda).filter(Boolean);
}

// ---------- Open Food Facts (brands + barcodes) ----------
const OFF_FIELDS = "code,product_name,brands,nutriments,serving_size,serving_quantity";

export function normalizeOff(p) {
  if (!p || !p.product_name) return null;
  const nu = p.nutriments || {};
  let cal = nu["energy-kcal_100g"];
  if (cal == null && nu["energy_100g"] != null) cal = nu["energy_100g"] / 4.184; // kJ -> kcal
  if (cal == null) return null;
  const g = (k) => (nu[k] != null && nu[k] !== "" ? Number(nu[k]) : undefined);
  const mg = (k) => (g(k) != null ? g(k) * 1000 : undefined);
  const servingG = Number(p.serving_quantity);
  const servings = servingG > 0
    ? [{ label: `${p.serving_size || "1 serving"}${/\d\s*(g|ml)\b/i.test(p.serving_size || "") ? "" : ` (${fmtG(round1(servingG))} g)`}`, mult: servingG / 100 }, ...gramServings()]
    : gramServings();
  return {
    key: "off:" + p.code,
    name: p.product_name.trim(),
    brand: (p.brands || "").split(",")[0].trim(),
    source: "off",
    n: {
      cal: Number(cal),
      p: g("proteins_100g"),
      c: g("carbohydrates_100g"),
      f: g("fat_100g"),
      sf: g("saturated-fat_100g"),
      chol: mg("cholesterol_100g"),
      na: mg("sodium_100g"),
      fib: g("fiber_100g"),
      sug: g("sugars_100g"),
    },
    servings,
  };
}

export async function searchOff(query, signal) {
  const params = new URLSearchParams({
    search_terms: query,
    search_simple: "1",
    action: "process",
    json: "1",
    page_size: "20",
    fields: OFF_FIELDS,
  });
  const res = await fetch(`https://world.openfoodfacts.org/cgi/search.pl?${params}`, { signal });
  if (!res.ok) throw new Error("Open Food Facts search failed (" + res.status + ")");
  const data = await res.json();
  return (data.products || []).map(normalizeOff).filter(Boolean);
}

export async function lookupBarcode(code) {
  const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`);
  if (!res.ok && res.status !== 404) throw new Error("Lookup failed (" + res.status + ")");
  const data = await res.json();
  if (data.status !== 1 || !data.product) return null;
  return normalizeOff({ ...data.product, code });
}
