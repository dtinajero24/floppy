import { searchCommon, searchUsda, searchOff, lookupBarcode, searchFoodList, gramServings } from "./api.js";
import { META_KEYS, mergeStates, whoAmI, findOrCreateGist, readGist, writeGist } from "./sync.js";

// ===================== Storage =====================
const STORE_KEY = "floppy:v1";
const SYNC_KEY = "floppy:sync"; // kept separate so the GitHub token is never uploaded
const MEALS = ["Breakfast", "Lunch", "Dinner", "Snacks"];

const defaults = () => ({
  goals: { cal: 2000, carbsPct: 50, fatPct: 30, proteinPct: 20, water: 8 },
  profile: { sex: "female", age: 30, ft: 5, inch: 6, lb: 160, activity: 1.375, rate: -0.5 },
  settings: { usdaKey: "" },
  days: {},
  weights: {},
  recent: [],
  custom: [],
  savedMeals: [],
  metaU: 0,
});

function normalize(saved) {
  const d = defaults();
  if (!saved || typeof saved !== "object") return d;
  return {
    ...d, ...saved,
    goals: { ...d.goals, ...saved.goals },
    profile: { ...d.profile, ...saved.profile },
    settings: { ...d.settings, ...saved.settings },
    days: saved.days || {}, weights: saved.weights || {},
    recent: saved.recent || [], custom: saved.custom || [], savedMeals: saved.savedMeals || [],
  };
}
function load() {
  try { return normalize(JSON.parse(localStorage.getItem(STORE_KEY))); } catch (e) { return defaults(); }
}
let state = load();

// Each day gets an "updated at" time (u) whenever it changes, and so do
// goals/settings/saved meals (metaU). Sync uses these to keep the newest copy.
const dayJson = (d) => { const { u, ...rest } = d; return JSON.stringify(rest); };
const metaJson = (st) => JSON.stringify(META_KEYS.map((k) => st[k]));
let hashes;
function rehash() {
  hashes = { meta: metaJson(state), days: {} };
  for (const [k, d] of Object.entries(state.days)) hashes.days[k] = dayJson(d);
}
rehash();

function save() {
  const now = Date.now();
  for (const [k, d] of Object.entries(state.days)) {
    const h = dayJson(d);
    if (hashes.days[k] !== h) { d.u = now; hashes.days[k] = h; }
  }
  const m = metaJson(state);
  if (m !== hashes.meta) { state.metaU = now; hashes.meta = m; }
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
  scheduleSync();
}

// ===================== Helpers =====================
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const r0 = (x) => Math.round(x || 0);
const r1 = (x) => Math.round((x || 0) * 10) / 10;
const num = (v, fallback = 0) => {
  const x = parseFloat(String(v).replace(",", "."));
  return Number.isFinite(x) ? x : fallback;
};

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function parseKey(k) {
  const [y, m, d] = k.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function shiftKey(k, days) {
  const d = parseKey(k);
  d.setDate(d.getDate() + days);
  return dateKey(d);
}
const todayKey = () => dateKey(new Date());
let currentDay = todayKey();

function dayLabel(k) {
  const t = todayKey();
  if (k === t) return "Today";
  if (k === shiftKey(t, -1)) return "Yesterday";
  if (k === shiftKey(t, 1)) return "Tomorrow";
  return parseKey(k).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function getDay(k, create = false) {
  if (!state.days[k] && create) state.days[k] = { entries: [], exercise: [] };
  return state.days[k] || { entries: [], exercise: [] };
}

const NUTRIENTS = ["cal", "p", "c", "f", "sf", "chol", "na", "fib", "sug"];

function scaleNutrients(n, factor) {
  const out = {};
  for (const k of NUTRIENTS) out[k] = n[k] == null ? undefined : n[k] * factor;
  return out;
}
function entryNutrients(e) {
  const s = e.food.servings[e.s] || e.food.servings[0];
  return scaleNutrients(e.food.n, s.mult * e.qty);
}
function sumNutrients(list) {
  const out = {};
  for (const k of NUTRIENTS) out[k] = 0;
  for (const n of list) for (const k of NUTRIENTS) out[k] += n[k] || 0;
  return out;
}
function macroGoals() {
  const g = state.goals;
  return {
    c: (g.cal * g.carbsPct) / 100 / 4,
    f: (g.cal * g.fatPct) / 100 / 9,
    p: (g.cal * g.proteinPct) / 100 / 4,
  };
}
function dayTotals(k) {
  const day = getDay(k);
  const food = sumNutrients(day.entries.map(entryNutrients));
  const exercise = day.exercise.reduce((a, x) => a + (x.cal || 0), 0);
  return { food, exercise, remaining: state.goals.cal - food.cal + exercise };
}
function qtyText(q) {
  return String(r1(q)).replace(/\.0$/, "");
}

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

// ===================== Sheets (pop-up panels) =====================
function openSheet(html, { onClose } = {}) {
  const back = document.createElement("div");
  back.className = "sheet-backdrop";
  back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(back);
  document.body.classList.add("no-scroll");
  requestAnimationFrame(() => back.classList.add("open"));
  const sheet = back.firstElementChild;
  sheet._close = () => {
    back.classList.remove("open");
    setTimeout(() => back.remove(), 200);
    if (document.querySelectorAll(".sheet-backdrop").length <= 1) document.body.classList.remove("no-scroll");
    onClose && onClose();
  };
  back.addEventListener("click", (e) => { if (e.target === back) sheet._close(); });
  sheet.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => sheet._close()));
  return sheet;
}
function closeAllSheets() {
  document.querySelectorAll(".sheet").forEach((s) => s._close());
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const sheets = document.querySelectorAll(".sheet");
    if (sheets.length) sheets[sheets.length - 1]._close();
  }
});

function sheetHeader(title, right = "") {
  return `<div class="sheet-head"><button class="link-btn" data-close>Cancel</button><h2>${esc(title)}</h2><div class="sheet-head-right">${right}</div></div>`;
}

// ===================== Diary view =====================
function renderDiary() {
  const day = getDay(currentDay);
  const t = dayTotals(currentDay);
  const mg = macroGoals();
  const over = t.remaining < 0;

  const macroBar = (label, val, goal, cls) => {
    const pct = goal > 0 ? Math.min(100, (val / goal) * 100) : 0;
    return `<div class="macro">
      <div class="macro-top"><span>${label}</span><span><b>${r0(val)}</b> / ${r0(goal)} g</span></div>
      <div class="bar"><div class="bar-fill ${cls}" style="width:${pct}%"></div></div>
    </div>`;
  };

  const mealHtml = MEALS.map((meal) => {
    const entries = day.entries.filter((e) => e.meal === meal);
    const kcal = entries.reduce((a, e) => a + (entryNutrients(e).cal || 0), 0);
    return `<div class="card meal">
      <div class="meal-head"><h3>${meal}</h3>${entries.length ? `<button class="mini-btn" data-save-meal="${meal}">Save meal</button>` : ""}<span class="kcal">${r0(kcal)}</span></div>
      ${entries.map((e) => {
        const s = e.food.servings[e.s] || e.food.servings[0];
        const sub = [e.food.brand, `${qtyText(e.qty)} × ${s.label}`].filter(Boolean).join(", ");
        return `<button class="row" data-entry="${e.id}">
          <span class="row-main"><span class="row-title">${esc(e.food.name)}</span><span class="row-sub">${esc(sub)}</span></span>
          <span class="row-kcal">${r0(entryNutrients(e).cal)}</span>
        </button>`;
      }).join("")}
      <button class="add-btn" data-add="${meal}">+ Add food</button>
    </div>`;
  }).join("");

  const exHtml = `<div class="card meal">
    <div class="meal-head"><h3>Exercise</h3><span class="kcal">${r0(t.exercise)}</span></div>
    ${day.exercise.map((x) => `<button class="row" data-ex="${x.id}">
      <span class="row-main"><span class="row-title">${esc(x.name)}</span><span class="row-sub">${x.min ? esc(x.min) + " minutes" : ""}</span></span>
      <span class="row-kcal">${r0(x.cal)}</span></button>`).join("")}
    <button class="add-btn" data-add-ex>+ Add exercise</button>
  </div>`;

  const water = day.water || 0;
  const waterGoal = Math.max(1, state.goals.water || 8);
  const cups = Math.min(16, Math.max(waterGoal, water));
  const waterHtml = `<div class="card water">
    <div class="meal-head"><h3>Water</h3><span class="kcal">${water} / ${waterGoal} cups</span></div>
    <div class="cups" role="group" aria-label="Water cups">
      ${Array.from({ length: cups }, (_, i) => `<button class="cup ${i < water ? "full" : ""}" data-cup="${i}" aria-label="${i < water ? "Remove" : "Add"} cup ${i + 1}" aria-pressed="${i < water}"></button>`).join("")}
    </div>
    <div class="water-btns">
      <button class="mini-btn" data-water="-1" ${water ? "" : "disabled"}>− 1 cup</button>
      <span class="muted">${water >= waterGoal ? "Goal reached 💧" : "Tap a glass to fill it"}</span>
      <button class="mini-btn" data-water="1">+ 1 cup</button>
    </div>
  </div>`;

  const f = t.food;
  const nutRow = (label, val, unit, goal) => `<tr><td>${label}</td><td>${r0(val)}${unit}</td><td class="muted">${goal != null ? r0(goal) + unit : ""}</td></tr>`;

  $("#view-diary").innerHTML = `
    <div class="card summary">
      <div class="summary-title">Calories Remaining</div>
      <div class="equation">
        <div><b>${r0(state.goals.cal)}</b><span>Goal</span></div><div class="op">−</div>
        <div><b>${r0(f.cal)}</b><span>Food</span></div><div class="op">+</div>
        <div><b>${r0(t.exercise)}</b><span>Exercise</span></div><div class="op">=</div>
        <div class="${over ? "over" : "good"}"><b>${r0(t.remaining)}</b><span>Remaining</span></div>
      </div>
      <div class="macros">
        ${macroBar("Carbs", f.c, mg.c, "carbs")}
        ${macroBar("Fat", f.f, mg.f, "fat")}
        ${macroBar("Protein", f.p, mg.p, "protein")}
      </div>
    </div>
    ${mealHtml}
    ${exHtml}
    ${waterHtml}
    <details class="card totals">
      <summary>Nutrition totals for the day</summary>
      <table>
        <tr class="muted"><td></td><td>Total</td><td>Goal</td></tr>
        ${nutRow("Calories", f.cal, "", state.goals.cal)}
        ${nutRow("Carbs", f.c, " g", mg.c)}
        ${nutRow("Fat", f.f, " g", mg.f)}
        ${nutRow("Protein", f.p, " g", mg.p)}
        ${nutRow("Saturated fat", f.sf, " g")}
        ${nutRow("Cholesterol", f.chol, " mg")}
        ${nutRow("Sodium", f.na, " mg", 2300)}
        ${nutRow("Fiber", f.fib, " g", 28)}
        ${nutRow("Sugar", f.sug, " g")}
      </table>
    </details>
    ${day.entries.length === 0 && getDay(shiftKey(currentDay, -1)).entries.length ? `<button class="ghost-btn" id="copyYesterday">Copy all food from the day before</button>` : ""}
  `;

  $("#dateLabel").textContent = dayLabel(currentDay);
}

$("#view-diary").addEventListener("click", (e) => {
  const add = e.target.closest("[data-add]");
  if (add) return openSearch(add.dataset.add);
  const row = e.target.closest("[data-entry]");
  if (row) {
    const entry = getDay(currentDay).entries.find((x) => x.id === row.dataset.entry);
    if (entry) openFood(entry.food, { entry });
    return;
  }
  const saveMeal = e.target.closest("[data-save-meal]");
  if (saveMeal) return openSaveMeal(saveMeal.dataset.saveMeal);
  const cup = e.target.closest("[data-cup]");
  const wbtn = e.target.closest("[data-water]");
  if (cup || wbtn) {
    const day = getDay(currentDay, true);
    const cur = day.water || 0;
    if (cup) { const i = +cup.dataset.cup; day.water = i < cur ? i : i + 1; }
    else day.water = Math.max(0, cur + +wbtn.dataset.water);
    save();
    renderDiary();
    return;
  }
  if (e.target.closest("[data-add-ex]")) return openExercise();
  const ex = e.target.closest("[data-ex]");
  if (ex) return openExercise(getDay(currentDay).exercise.find((x) => x.id === ex.dataset.ex));
  if (e.target.id === "copyYesterday") {
    const prev = getDay(shiftKey(currentDay, -1));
    const day = getDay(currentDay, true);
    day.entries.push(...prev.entries.map((x) => ({ ...x, id: uid() })));
    save();
    renderAll();
    toast("Copied " + prev.entries.length + " foods");
  }
});

// ===================== Search sheet =====================
const searchCache = new Map();

function foodRowHtml(food, s = 0, qty = 1) {
  const serving = food.servings[s] || food.servings[0];
  const kcal = food.n.cal * serving.mult * qty;
  const sub = [food.brand, `${qtyText(qty)} × ${serving.label}`].filter(Boolean).join(", ");
  return `<div class="row result" data-key="${esc(food.key)}">
    <span class="row-main"><span class="row-title">${esc(food.name)}</span><span class="row-sub">${esc(sub)}</span></span>
    <span class="row-kcal">${r0(kcal)}<small>cal</small></span>
    <button class="plus" aria-label="Quick add ${esc(food.name)}" data-quick="${esc(food.key)}">+</button>
  </div>`;
}

function openSearch(meal) {
  const sheet = openSheet(`
    ${sheetHeader("Add to " + meal)}
    <div class="search-box"><input id="q" type="search" placeholder="Search for a food (e.g. banana, Chobani)" autocomplete="off" enterkeyhint="search"></div>
    <div class="chip-row">
      <button class="chip" data-act="barcode">📷 Barcode</button>
      <button class="chip" data-act="quick">⚡ Quick add</button>
      <button class="chip" data-act="create">✏️ Create food</button>
    </div>
    <div id="results" class="results"></div>
  `);
  const input = $("#q", sheet);
  const results = $("#results", sheet);
  const foodsByKey = new Map();
  let abort;
  let timer;
  let latest = "";

  const section = (title, html, id) => `<div class="section" ${id ? `id="${id}"` : ""}><div class="section-title">${title}</div>${html}</div>`;
  const listHtml = (foods) => {
    foods.forEach((f) => foodsByKey.set(f.key, f));
    return foods.map((f) => foodRowHtml(f)).join("");
  };

  function showEmpty() {
    const recent = state.recent.slice(0, 25);
    recent.forEach((r) => foodsByKey.set(r.food.key, r.food));
    let html = "";
    if (state.savedMeals.length) html += section("My meals", state.savedMeals.map(mealRowHtml).join(""));
    if (recent.length) {
      html += section("Recent", recent.map((r) => foodRowHtml(r.food, r.s, r.qty)).join(""));
    }
    if (state.custom.length) html += section("My foods", listHtml(state.custom));
    if (!html) html = `<div class="empty">Type a food above. Nutrition facts fill in automatically.<br><br>Try “banana”, “chicken breast”, or a brand like “Chobani”.</div>`;
    results.innerHTML = html;
  }

  async function runSearch(q) {
    latest = q;
    abort?.abort();
    if (q.trim().length < 2) return showEmpty();

    const mine = searchFoodList(state.custom, q);
    const common = searchCommon(q);
    const meals = searchFoodList(state.savedMeals, q);
    results.innerHTML =
      (meals.length ? section("My meals", meals.map(mealRowHtml).join("")) : "") +
      (mine.length ? section("My foods", listHtml(mine)) : "") +
      (common.length ? section("Common foods", listHtml(common)) : "") +
      section("USDA food database", `<div class="loading">Searching…</div>`, "usdaSec") +
      section("Brands &amp; packaged foods", `<div class="loading">Searching…</div>`, "offSec");

    abort = new AbortController();
    const signal = abort.signal;
    const fill = (id, foods, err) => {
      if (latest !== q) return;
      const el = $("#" + id, results);
      if (!el) return;
      const title = el.querySelector(".section-title").outerHTML;
      el.innerHTML = title + (err ? `<div class="empty small">${err}</div>` : foods.length ? listHtml(foods) : `<div class="empty small">No matches.</div>`);
    };
    const cached = (src, fn) => {
      const ck = src + "|" + q.toLowerCase();
      if (searchCache.has(ck)) return Promise.resolve(searchCache.get(ck));
      return fn().then((r) => { searchCache.set(ck, r); return r; });
    };

    cached("usda", () => searchUsda(q, state.settings.usdaKey, signal))
      .then((r) => fill("usdaSec", r))
      .catch((e) => {
        if (e.name === "AbortError") return;
        fill("usdaSec", [], e.message === "rate-limit"
          ? "USDA's free demo key hit its hourly limit. Add your own free key in <b>Goals → Settings</b>."
          : "Couldn't reach the USDA database (are you offline?).");
      });
    cached("off", () => searchOff(q, signal))
      .then((r) => fill("offSec", r))
      .catch((e) => { if (e.name !== "AbortError") fill("offSec", [], "Couldn't reach Open Food Facts (are you offline?)."); });
  }

  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value;
    // Instant local results, debounced online results.
    if (q.trim().length < 2) return runSearch(q);
    timer = setTimeout(() => runSearch(q), 450);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { clearTimeout(timer); runSearch(input.value); input.blur(); }
  });

  results.addEventListener("click", (e) => {
    const quickMeal = e.target.closest("[data-quick-meal]");
    if (quickMeal) {
      const sm = state.savedMeals.find((x) => x.id === quickMeal.dataset.quickMeal);
      addSavedMeal(sm, meal);
      quickMeal.textContent = "✓";
      quickMeal.classList.add("done");
      return;
    }
    const mealRow = e.target.closest("[data-meal-id]");
    if (mealRow) {
      const sm = state.savedMeals.find((x) => x.id === mealRow.dataset.mealId);
      if (sm) openSavedMeal(sm, meal, sheet);
      return;
    }
    const quick = e.target.closest("[data-quick]");
    if (quick) {
      const food = foodsByKey.get(quick.dataset.quick);
      const rec = state.recent.find((r) => r.food.key === food.key);
      addEntry(food, meal, rec ? rec.s : 0, rec ? rec.qty : 1);
      quick.textContent = "✓";
      quick.classList.add("done");
      toast(`Added ${food.name} to ${meal}`);
      return;
    }
    const row = e.target.closest("[data-key]");
    if (row) {
      const food = foodsByKey.get(row.dataset.key);
      const rec = state.recent.find((r) => r.food.key === food.key);
      openFood(food, { meal, s: rec?.s, qty: rec?.qty, onAdded: () => sheet._close() });
    }
  });

  sheet.querySelector(".chip-row").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "barcode") openBarcode(meal, sheet);
    if (act === "quick") openQuickAdd(meal, sheet);
    if (act === "create") openCustomFood(meal, sheet, input.value);
  });

  showEmpty();
  setTimeout(() => input.focus(), 250);
}

// ===================== Saved meals =====================
const mealKcal = (sm) => sm.items.reduce((a, it) => a + (entryNutrients(it).cal || 0), 0);

function mealRowHtml(sm) {
  return `<div class="row result" data-meal-id="${esc(sm.id)}">
    <span class="row-main"><span class="row-title">🍽️ ${esc(sm.name)}</span><span class="row-sub">${sm.items.length} item${sm.items.length === 1 ? "" : "s"}: ${esc(sm.items.map((i) => i.food.name).join(" · "))}</span></span>
    <span class="row-kcal">${r0(mealKcal(sm))}<small>cal</small></span>
    <button class="plus" aria-label="Add meal ${esc(sm.name)}" data-quick-meal="${esc(sm.id)}">+</button>
  </div>`;
}

function addSavedMeal(sm, meal) {
  const day = getDay(currentDay, true);
  for (const it of sm.items) {
    day.entries.push({ id: uid(), meal, food: it.food, s: it.s, qty: it.qty });
    rememberRecent(it.food, it.s, it.qty);
  }
  save();
  renderAll();
  toast(`Added “${sm.name}” to ${meal}`);
}

function openSaveMeal(meal) {
  const items = getDay(currentDay).entries.filter((e) => e.meal === meal).map(({ food, s, qty }) => ({ food, s, qty }));
  const sheet = openSheet(`
    ${sheetHeader("Save meal", `<button class="link-btn strong" id="smSave">Save</button>`)}
    <p class="hint">Save these ${items.length} foods together so you can add them all with one tap next time.</p>
    <div class="form card-lite">
      <label class="field"><span>Meal name</span><input id="smName" type="text" placeholder="e.g. My usual breakfast" value="My ${meal.toLowerCase()}"></label>
    </div>
    <div class="section list-card">${items.map((it) => `<div class="row"><span class="row-main"><span class="row-title">${esc(it.food.name)}</span><span class="row-sub">${qtyText(it.qty)} × ${esc((it.food.servings[it.s] || it.food.servings[0]).label)}</span></span><span class="row-kcal">${r0(entryNutrients(it).cal)}</span></div>`).join("")}</div>
  `);
  const name = $("#smName", sheet);
  setTimeout(() => { name.focus(); name.select(); }, 250);
  const doSave = () => {
    const n = name.value.trim();
    if (!n) return toast("Give the meal a name");
    state.savedMeals.unshift({ id: uid(), name: n, items });
    save();
    sheet._close();
    toast(`Saved “${n}”. Find it under My meals when you add food.`);
  };
  $("#smSave", sheet).addEventListener("click", doSave);
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") doSave(); });
}

function openSavedMeal(sm, meal, parent) {
  const total = sumNutrients(sm.items.map(entryNutrients));
  const sheet = openSheet(`
    ${sheetHeader(sm.name, `<button class="link-btn strong" id="smAdd">Add</button>`)}
    <div class="section list-card">${sm.items.map((it) => `<div class="row"><span class="row-main"><span class="row-title">${esc(it.food.name)}</span><span class="row-sub">${qtyText(it.qty)} × ${esc((it.food.servings[it.s] || it.food.servings[0]).label)}</span></span><span class="row-kcal">${r0(entryNutrients(it).cal)}</span></div>`).join("")}</div>
    ${macroDonut(total)}
    <button class="primary-btn" id="smAdd2">Add all to ${esc(meal)}</button>
    <button class="danger-btn" id="smDel">Delete saved meal</button>
  `);
  const add = () => { addSavedMeal(sm, meal); sheet._close(); parent?._close(); };
  $("#smAdd", sheet).addEventListener("click", add);
  $("#smAdd2", sheet).addEventListener("click", add);
  $("#smDel", sheet).addEventListener("click", () => {
    if (!confirm(`Delete the saved meal “${sm.name}”? Foods already in your diary stay.`)) return;
    state.savedMeals = state.savedMeals.filter((x) => x.id !== sm.id);
    save();
    sheet._close();
    parent?._close();
    toast("Saved meal deleted");
  });
}

function addEntry(food, meal, s, qty) {
  const day = getDay(currentDay, true);
  day.entries.push({ id: uid(), meal, food, s, qty });
  rememberRecent(food, s, qty);
  save();
  renderAll();
}

function rememberRecent(food, s, qty) {
  if (food.source === "quick") return;
  state.recent = [{ food, s, qty }, ...state.recent.filter((r) => r.food.key !== food.key)].slice(0, 40);
}

// ===================== Food detail sheet =====================
function nutritionLabel(n) {
  const v = (x, unit) => (x == null ? "–" : `${unit === "mg" ? r0(x) : r1(x)} ${unit}`);
  return `<div class="nf">
    <div class="nf-title">Nutrition Facts</div>
    <div class="nf-row nf-cal"><b>Calories</b><b>${r0(n.cal)}</b></div>
    <div class="nf-row"><b>Total Fat</b><span>${v(n.f, "g")}</span></div>
    <div class="nf-row indent"><span>Saturated Fat</span><span>${v(n.sf, "g")}</span></div>
    <div class="nf-row"><b>Cholesterol</b><span>${v(n.chol, "mg")}</span></div>
    <div class="nf-row"><b>Sodium</b><span>${v(n.na, "mg")}</span></div>
    <div class="nf-row"><b>Total Carbohydrates</b><span>${v(n.c, "g")}</span></div>
    <div class="nf-row indent"><span>Dietary Fiber</span><span>${v(n.fib, "g")}</span></div>
    <div class="nf-row indent"><span>Total Sugars</span><span>${v(n.sug, "g")}</span></div>
    <div class="nf-row"><b>Protein</b><span>${v(n.p, "g")}</span></div>
  </div>`;
}

function macroDonut(n) {
  const c = (n.c || 0) * 4, f = (n.f || 0) * 9, p = (n.p || 0) * 4;
  const tot = c + f + p;
  const pc = tot ? (c / tot) * 100 : 0, pf = tot ? (f / tot) * 100 : 0, pp = tot ? 100 - pc - pf : 0;
  const ring = tot
    ? `conic-gradient(var(--carbs) 0 ${pc}%, var(--fat) ${pc}% ${pc + pf}%, var(--protein) ${pc + pf}% 100%)`
    : "var(--line)";
  return `<div class="donut-wrap">
    <div class="donut" style="background:${ring}"><div class="donut-hole"><b>${r0(n.cal)}</b><span>cal</span></div></div>
    <div class="donut-legend">
      <div><i class="dot carbs"></i><b>${r0(pc)}%</b> Carbs <span>${r1(n.c)} g</span></div>
      <div><i class="dot fat"></i><b>${r0(pf)}%</b> Fat <span>${r1(n.f)} g</span></div>
      <div><i class="dot protein"></i><b>${r0(pp)}%</b> Protein <span>${r1(n.p)} g</span></div>
    </div>
  </div>`;
}

const SOURCE_NAMES = { common: "Common foods", usda: "USDA FoodData Central", off: "Open Food Facts", custom: "My foods", quick: "Quick add" };

function openFood(food, { meal, entry, s = 0, qty = 1, onAdded } = {}) {
  const editing = !!entry;
  if (editing) { s = entry.s; qty = entry.qty; meal = entry.meal; }
  if (!food.servings[s]) s = 0;
  const sheet = openSheet(`
    ${sheetHeader(editing ? "Edit entry" : "Add food", `<button class="link-btn strong" id="saveFood">${editing ? "Save" : "Add"}</button>`)}
    <div class="food-head">
      <div class="food-name">${esc(food.name)}</div>
      ${food.brand ? `<div class="food-brand">${esc(food.brand)}</div>` : ""}
      <div class="source">Source: ${SOURCE_NAMES[food.source] || food.source}</div>
    </div>
    <div class="form card-lite">
      <label class="field"><span>Serving size</span>
        <select id="serving">${food.servings.map((sv, i) => `<option value="${i}" ${i === s ? "selected" : ""}>${esc(sv.label)}</option>`).join("")}</select>
      </label>
      <label class="field"><span>Number of servings</span>
        <input id="qty" type="text" inputmode="decimal" value="${qtyText(qty)}">
      </label>
      <label class="field"><span>Meal</span>
        <select id="meal">${MEALS.map((m) => `<option ${m === meal ? "selected" : ""}>${m}</option>`).join("")}</select>
      </label>
    </div>
    <div id="foodLive"></div>
    ${editing ? `<button class="danger-btn" id="deleteEntry">Delete entry</button>` : ""}
  `);

  const servingEl = $("#serving", sheet);
  const qtyEl = $("#qty", sheet);
  const mealEl = $("#meal", sheet);
  const live = $("#foodLive", sheet);
  const update = () => {
    const sv = food.servings[+servingEl.value];
    const n = scaleNutrients(food.n, sv.mult * Math.max(0, num(qtyEl.value, 0)));
    live.innerHTML = macroDonut(n) + nutritionLabel(n);
  };
  servingEl.addEventListener("change", update);
  qtyEl.addEventListener("input", update);
  qtyEl.addEventListener("focus", () => qtyEl.select());
  update();

  $("#saveFood", sheet).addEventListener("click", () => {
    const q = num(qtyEl.value, 0);
    if (q <= 0) { qtyEl.focus(); return toast("Enter how many servings"); }
    const sIdx = +servingEl.value;
    if (editing) {
      Object.assign(entry, { s: sIdx, qty: q, meal: mealEl.value });
      rememberRecent(food, sIdx, q);
      save();
      renderAll();
      sheet._close();
      toast("Saved");
    } else {
      addEntry(food, mealEl.value, sIdx, q);
      sheet._close();
      onAdded && onAdded();
      toast(`Added ${food.name} to ${mealEl.value}`);
    }
  });
  $("#deleteEntry", sheet)?.addEventListener("click", () => {
    const day = getDay(currentDay);
    day.entries = day.entries.filter((x) => x.id !== entry.id);
    save();
    renderAll();
    sheet._close();
    toast("Deleted");
  });
}

// ===================== Quick add =====================
function openQuickAdd(meal, parent) {
  const sheet = openSheet(`
    ${sheetHeader("Quick add", `<button class="link-btn strong" id="qaSave">Add</button>`)}
    <p class="hint">Know the calories? Just type them in.</p>
    <div class="form card-lite">
      <label class="field"><span>Calories</span><input id="qaCal" type="text" inputmode="decimal" placeholder="0"></label>
      <label class="field"><span>Carbs (g)</span><input id="qaC" type="text" inputmode="decimal" placeholder="optional"></label>
      <label class="field"><span>Fat (g)</span><input id="qaF" type="text" inputmode="decimal" placeholder="optional"></label>
      <label class="field"><span>Protein (g)</span><input id="qaP" type="text" inputmode="decimal" placeholder="optional"></label>
      <label class="field"><span>Meal</span><select id="qaMeal">${MEALS.map((m) => `<option ${m === meal ? "selected" : ""}>${m}</option>`).join("")}</select></label>
    </div>
  `);
  setTimeout(() => $("#qaCal", sheet).focus(), 250);
  $("#qaSave", sheet).addEventListener("click", () => {
    const cal = num($("#qaCal", sheet).value, NaN);
    if (!Number.isFinite(cal) || cal < 0) return toast("Enter calories");
    const opt = (id) => { const v = num($(id, sheet).value, NaN); return Number.isFinite(v) ? v : undefined; };
    const food = {
      key: "quick:" + uid(), name: "Quick add", brand: "", source: "quick",
      n: { cal, c: opt("#qaC"), f: opt("#qaF"), p: opt("#qaP") },
      servings: [{ label: "1 entry", mult: 1 }],
    };
    const m = $("#qaMeal", sheet).value;
    addEntry(food, m, 0, 1);
    sheet._close();
    parent?._close();
    toast(`Added ${r0(cal)} cal to ${m}`);
  });
}

// ===================== Create custom food =====================
function openCustomFood(meal, parent, prefill = "") {
  const f = (id, label, ph = "optional") => `<label class="field"><span>${label}</span><input id="${id}" type="text" inputmode="decimal" placeholder="${ph}"></label>`;
  const sheet = openSheet(`
    ${sheetHeader("Create food", `<button class="link-btn strong" id="cfSave">Save</button>`)}
    <p class="hint">Copy the numbers from the package's nutrition label (per serving).</p>
    <div class="form card-lite">
      <label class="field"><span>Food name</span><input id="cfName" type="text" value="${esc(prefill)}" placeholder="e.g. Grandma's lasagna"></label>
      <label class="field"><span>Brand</span><input id="cfBrand" type="text" placeholder="optional"></label>
      <label class="field"><span>Serving size</span><input id="cfServ" type="text" placeholder="e.g. 1 cup"></label>
      ${f("cfGrams", "Serving weight (g)")}
    </div>
    <div class="form card-lite">
      ${f("cfCal", "Calories", "required")}
      ${f("cfF", "Total fat (g)")}
      ${f("cfSF", "Saturated fat (g)")}
      ${f("cfChol", "Cholesterol (mg)")}
      ${f("cfNa", "Sodium (mg)")}
      ${f("cfC", "Total carbs (g)")}
      ${f("cfFib", "Fiber (g)")}
      ${f("cfSug", "Sugars (g)")}
      ${f("cfP", "Protein (g)")}
    </div>
  `);
  setTimeout(() => $(prefill ? "#cfServ" : "#cfName", sheet).focus(), 250);
  $("#cfSave", sheet).addEventListener("click", () => {
    const val = (id) => { const v = num($(id, sheet).value, NaN); return Number.isFinite(v) ? v : undefined; };
    const name = $("#cfName", sheet).value.trim();
    const cal = val("#cfCal");
    if (!name) return toast("Give the food a name");
    if (cal == null) return toast("Enter calories");
    const servLabel = $("#cfServ", sheet).value.trim() || "1 serving";
    const grams = val("#cfGrams");
    const servings = [{ label: grams ? `${servLabel} (${grams} g)` : servLabel, mult: 1 }];
    if (grams) servings.push({ label: "100 g", mult: 100 / grams }, { label: "1 g", mult: 1 / grams });
    const food = {
      key: "custom:" + uid(), name, brand: $("#cfBrand", sheet).value.trim(), source: "custom",
      n: { cal, f: val("#cfF"), sf: val("#cfSF"), chol: val("#cfChol"), na: val("#cfNa"), c: val("#cfC"), fib: val("#cfFib"), sug: val("#cfSug"), p: val("#cfP") },
      servings,
    };
    state.custom.unshift(food);
    save();
    sheet._close();
    openFood(food, { meal, onAdded: () => parent?._close() });
  });
}

// ===================== Barcode =====================
const BARCODE_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];
let detectorPromise;

// Use the browser's built-in scanner when it has one (Chrome on Android/Mac),
// otherwise load the bundled ZXing scanner (Safari/iPhone, Firefox, desktop Chrome).
function getBarcodeDetector() {
  detectorPromise ??= (async () => {
    if ("BarcodeDetector" in window) {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        if (BARCODE_FORMATS.every((f) => supported.includes(f))) return new window.BarcodeDetector({ formats: BARCODE_FORMATS });
      } catch (e) { /* fall back */ }
    }
    const mod = await import("./vendor/barcode-detector.js");
    const wasmUrl = new URL("./vendor/zxing_reader.wasm", import.meta.url).href;
    mod.setZXingModuleOverrides({ locateFile: (path, prefix) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) });
    return new mod.BarcodeDetector({ formats: BARCODE_FORMATS });
  })();
  detectorPromise.catch(() => { detectorPromise = undefined; });
  return detectorPromise;
}

function openBarcode(meal, parent) {
  const hasCamera = !!navigator.mediaDevices?.getUserMedia;
  let stream, scanning = false;
  const stopCamera = () => {
    scanning = false;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };
  const sheet = openSheet(`
    ${sheetHeader("Scan barcode")}
    ${hasCamera ? `
      <div class="scanner" id="bcScanner">
        <video id="bcVideo" playsinline muted autoplay></video>
        <div class="scan-frame"><div class="scan-line"></div></div>
        <div class="scan-status" id="bcStatus">Starting camera…</div>
      </div>
      <button class="ghost-btn scan-retry" id="bcCam" hidden>📷 Turn on camera</button>` : `
      <p class="hint">This browser can't use the camera. Type the numbers under the barcode instead.</p>`}
    <p class="hint center">Or type the numbers under the barcode:</p>
    <div class="form card-lite">
      <label class="field"><span>Barcode</span><input id="bcCode" type="text" inputmode="numeric" placeholder="e.g. 0123456789012"></label>
    </div>
    <button class="primary-btn" id="bcLook">Look up</button>
    <div id="bcMsg" class="hint"></div>
  `, { onClose: stopCamera });

  const msg = $("#bcMsg", sheet);
  const status = (t) => { const el = $("#bcStatus", sheet); if (el) el.textContent = t; };

  async function look(code) {
    code = code.replace(/\D/g, "");
    if (code.length < 6) return toast("Enter a valid barcode");
    msg.textContent = "Looking up " + code + "…";
    try {
      let food = await lookupBarcode(code);
      // US UPC-A codes (12 digits) are often stored as EAN-13 with a leading 0.
      if (!food && code.length === 12) food = await lookupBarcode("0" + code);
      if (!food) {
        msg.innerHTML = `Barcode ${esc(code)} isn't in Open Food Facts yet. <button class="link-btn" id="bcCreate">Create this food yourself</button>`;
        $("#bcCreate", sheet).onclick = () => { sheet._close(); openCustomFood(meal, parent); };
        return;
      }
      msg.textContent = "";
      sheet._close();
      openFood(food, { meal, onAdded: () => parent?._close() });
    } catch (e) {
      msg.textContent = "Couldn't look that up. Check your connection and try again.";
    }
  }
  $("#bcLook", sheet).addEventListener("click", () => look($("#bcCode", sheet).value));
  $("#bcCode", sheet).addEventListener("keydown", (e) => { if (e.key === "Enter") look(e.target.value); });
  $("#bcCode", sheet).addEventListener("focus", stopCamera);

  async function startCamera() {
    const video = $("#bcVideo", sheet);
    const retry = $("#bcCam", sheet);
    const scanner = $("#bcScanner", sheet);
    retry.hidden = true;
    scanner.hidden = false;
    status("Starting camera…");
    try {
      const detectorP = getBarcodeDetector();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (!sheet.isConnected) return stopCamera();
      video.srcObject = stream;
      await video.play().catch(() => {});
      status("Loading scanner…");
      const detector = await detectorP;
      status("Point the camera at a barcode");
      scanning = true;
      const tick = async () => {
        if (!scanning) return;
        try {
          if (video.readyState >= 2) {
            const codes = await detector.detect(video);
            const hit = codes.find((c) => /^\d{6,14}$/.test(c.rawValue));
            if (hit && scanning) {
              stopCamera();
              navigator.vibrate?.(80);
              status("Found " + hit.rawValue);
              $("#bcCode", sheet).value = hit.rawValue;
              return look(hit.rawValue);
            }
          }
        } catch (e) { /* keep trying */ }
        setTimeout(tick, 120);
      };
      tick();
    } catch (e) {
      console.warn("Barcode camera failed:", e);
      stopCamera();
      scanner.hidden = true;
      retry.hidden = false;
      const denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
      msg.innerHTML = denied
        ? "Camera access was blocked. To allow it on iPhone: tap <b>aA</b> in Safari's address bar → <b>Website Settings</b> → <b>Camera: Allow</b>. On Android: tap the icon left of the web address → <b>Permissions</b> → <b>Camera</b>."
        : "Couldn't start the camera. You can type the barcode number instead.";
    }
  }
  $("#bcCam", sheet)?.addEventListener("click", startCamera);
  if (hasCamera) startCamera();
}

// ===================== Exercise =====================
const EXERCISES = [
  ["Walking (moderate)", 3.5], ["Walking (brisk)", 4.3], ["Running (6 mph)", 9.8], ["Cycling (moderate)", 7.5],
  ["Swimming", 6], ["Weight lifting", 5], ["HIIT", 8], ["Elliptical", 5], ["Yoga", 2.5], ["Hiking", 6],
  ["Dancing", 5], ["Stairs / StairMaster", 9], ["Other", 0],
];

function openExercise(existing) {
  const weightKg = (state.profile.lb || 160) * 0.4536;
  const sheet = openSheet(`
    ${sheetHeader(existing ? "Edit exercise" : "Add exercise", `<button class="link-btn strong" id="exSave">${existing ? "Save" : "Add"}</button>`)}
    <div class="form card-lite">
      <label class="field"><span>Activity</span>
        <select id="exType">${EXERCISES.map(([n]) => `<option ${existing?.name === n ? "selected" : ""}>${n}</option>`).join("")}</select>
      </label>
      <label class="field" id="exNameWrap" hidden><span>Name</span><input id="exName" type="text" placeholder="e.g. Pickleball"></label>
      <label class="field"><span>Minutes</span><input id="exMin" type="text" inputmode="numeric" value="${existing?.min ?? 30}"></label>
      <label class="field"><span>Calories burned</span><input id="exCal" type="text" inputmode="numeric" value="${existing ? r0(existing.cal) : ""}"></label>
    </div>
    <p class="hint">Calories are estimated from your weight (${r0(state.profile.lb)} lb, set in Goals). You can type your own number.</p>
    ${existing ? `<button class="danger-btn" id="exDel">Delete exercise</button>` : ""}
  `);
  const type = $("#exType", sheet), min = $("#exMin", sheet), cal = $("#exCal", sheet), nameWrap = $("#exNameWrap", sheet);
  if (existing && !EXERCISES.some(([n]) => n === existing.name)) {
    type.value = "Other";
    $("#exName", sheet).value = existing.name;
  }
  const estimate = () => {
    const met = EXERCISES.find(([n]) => n === type.value)[1];
    nameWrap.hidden = type.value !== "Other";
    if (met) cal.value = r0(met * weightKg * (num(min.value) / 60));
  };
  type.addEventListener("change", estimate);
  min.addEventListener("input", estimate);
  if (!existing) estimate(); else nameWrap.hidden = type.value !== "Other";

  $("#exSave", sheet).addEventListener("click", () => {
    const name = type.value === "Other" ? ($("#exName", sheet).value.trim() || "Exercise") : type.value;
    const item = { id: existing?.id || uid(), name, min: r0(num(min.value)), cal: num(cal.value) };
    const day = getDay(currentDay, true);
    if (existing) Object.assign(day.exercise.find((x) => x.id === existing.id), item);
    else day.exercise.push(item);
    save();
    renderAll();
    sheet._close();
  });
  $("#exDel", sheet)?.addEventListener("click", () => {
    const day = getDay(currentDay);
    day.exercise = day.exercise.filter((x) => x.id !== existing.id);
    save();
    renderAll();
    sheet._close();
  });
}

// ===================== Progress view =====================
function renderProgress() {
  const t = todayKey();
  const days = [];
  for (let i = 6; i >= 0; i--) days.push(shiftKey(t, -i));
  const rows = days.map((k) => ({ k, logged: getDay(k).entries.length > 0, ...dayTotals(k) }));
  const logged = rows.filter((r) => r.logged);
  const avg = logged.length ? logged.reduce((a, r) => a + r.food.cal, 0) / logged.length : 0;
  const max = Math.max(state.goals.cal, ...rows.map((r) => r.food.cal)) * 1.05;

  // Streak: consecutive days with food logged, ending today (or yesterday if today is empty).
  let streak = 0;
  let k = getDay(t).entries.length ? t : shiftKey(t, -1);
  while (getDay(k).entries.length) { streak++; k = shiftKey(k, -1); }

  const goalPct = (state.goals.cal / max) * 100;
  const weights = weightList();
  const latestW = weights[weights.length - 1];
  const firstW = weights[0];
  const change = latestW && firstW ? latestW.lb - firstW.lb : 0;
  const shortDate = (k) => parseKey(k).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  $("#view-progress").innerHTML = `
    <div class="stat-grid">
      <div class="card stat"><b>${streak}</b><span>day streak 🔥</span></div>
      <div class="card stat"><b>${r0(avg)}</b><span>avg cal (logged days)</span></div>
      <div class="card stat"><b>${logged.filter((r) => r.food.cal <= state.goals.cal + r.exercise).length}/${logged.length}</b><span>days under goal</span></div>
    </div>
    <div class="card">
      <h3 class="card-title">Weight</h3>
      <div class="weight-log">
        <input id="wDate" type="date" value="${t}" max="${t}" aria-label="Date">
        <input id="wLb" type="text" inputmode="decimal" placeholder="lb" value="${latestW ? latestW.lb : ""}" aria-label="Weight in pounds">
        <button class="primary-btn" id="wLog">Log</button>
      </div>
      ${weights.length ? `
        <p class="weight-summary"><b>${latestW.lb} lb</b> on ${shortDate(latestW.k)}${weights.length > 1 ? ` · <span class="${change <= 0 ? "down" : "up"}">${change > 0 ? "+" : change < 0 ? "−" : "±"}${r1(Math.abs(change))} lb</span> since ${shortDate(firstW.k)}` : ""}</p>
        <div class="chart-wrap" id="wChart"></div>
        <details class="weight-table">
          <summary>All entries (${weights.length})</summary>
          ${weights.slice().reverse().map((w, i, arr) => {
            const prev = arr[i + 1];
            const d = prev ? w.lb - prev.lb : null;
            return `<div class="row"><span class="row-main"><span class="row-title">${shortDate(w.k)}, ${parseKey(w.k).getFullYear()}</span>${d != null ? `<span class="row-sub">${d > 0 ? "+" : d < 0 ? "−" : "±"}${r1(Math.abs(d))} lb</span>` : ""}</span><span class="row-kcal">${w.lb} lb</span><button class="x-btn" data-wdel="${w.k}" aria-label="Delete weight for ${shortDate(w.k)}">×</button></div>`;
          }).join("")}
        </details>` : `<p class="hint">Log your weight to see your trend here. Once a week is plenty.</p>`}
    </div>
    <div class="card">
      <h3 class="card-title">Last 7 days</h3>
      <div class="week">
        ${rows.map((r) => {
          const pct = (r.food.cal / max) * 100;
          const over = r.food.cal > state.goals.cal + r.exercise;
          return `<button class="week-row" data-day="${r.k}">
            <span class="week-day">${dayLabel(r.k)}</span>
            <span class="week-track"><span class="week-bar ${over ? "over" : ""}" style="width:${pct}%"></span><span class="week-goal" style="left:${goalPct}%"></span></span>
            <span class="week-val">${r.logged ? r0(r.food.cal) : "–"}</span>
          </button>`;
        }).join("")}
      </div>
      <p class="hint">The line marks your goal of ${r0(state.goals.cal)} cal. Tap a day to open it.</p>
    </div>
  `;
  if (weights.length) drawWeightChart($("#wChart"), weights.slice(-90));
}

// ===================== Weight =====================
function weightList() {
  return Object.entries(state.weights)
    .filter(([, w]) => w && w.lb != null)
    .map(([k, w]) => ({ k, lb: w.lb }))
    .sort((a, b) => (a.k < b.k ? -1 : 1));
}

function logWeight() {
  const lb = num($("#wLb").value, NaN);
  const k = $("#wDate").value || todayKey();
  if (!Number.isFinite(lb) || lb < 50 || lb > 1000) return toast("Enter your weight in pounds");
  state.weights[k] = { lb: r1(lb), u: Date.now() };
  const latest = weightList().pop();
  if (latest) state.profile.lb = latest.lb; // keeps the goal calculator and exercise estimates current
  save();
  renderAll();
  toast(`Logged ${r1(lb)} lb`);
}

function niceStep(range) {
  for (const s of [0.5, 1, 2, 5, 10, 20, 50]) if (range / s <= 4) return s;
  return 100;
}

// Single-series line chart: 2px line, 8px markers with a surface ring, light grid,
// last value labeled directly, crosshair + tooltip on hover/touch.
function drawWeightChart(el, pts) {
  const W = Math.max(260, el.clientWidth || ($("main").clientWidth - 52));
  const H = 190, L = 40, R = 58, T = 14, B = 26;
  const t0 = parseKey(pts[0].k).getTime(), t1 = parseKey(pts[pts.length - 1].k).getTime();
  const lbs = pts.map((p) => p.lb);
  let lo = Math.min(...lbs), hi = Math.max(...lbs);
  const step = niceStep(Math.max(2, hi - lo));
  lo = Math.floor((lo - step * 0.25) / step) * step;
  hi = Math.ceil((hi + step * 0.25) / step) * step;
  const x = (k) => (t1 === t0 ? L + (W - L - R) / 2 : L + ((parseKey(k).getTime() - t0) / (t1 - t0)) * (W - L - R));
  const y = (lb) => T + (1 - (lb - lo) / (hi - lo)) * (H - T - B);
  const fmt = (k) => parseKey(k).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  let grid = "";
  for (let v = lo; v <= hi + 1e-9; v += step) {
    grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="c-grid"/><text x="${L - 6}" y="${y(v) + 4}" class="c-axis" text-anchor="end">${r1(v)}</text>`;
  }
  const xLabels = pts.length > 1
    ? `<text x="${L}" y="${H - 6}" class="c-axis">${fmt(pts[0].k)}</text><text x="${W - R}" y="${H - 6}" class="c-axis" text-anchor="end">${fmt(pts[pts.length - 1].k)}</text>`
    : `<text x="${x(pts[0].k)}" y="${H - 6}" class="c-axis" text-anchor="middle">${fmt(pts[0].k)}</text>`;
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(p.k).toFixed(1)},${y(p.lb).toFixed(1)}`).join("");
  const showMarkers = pts.length <= 30;
  const last = pts[pts.length - 1];

  el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight over time, from ${pts[0].lb} to ${last.lb} lb">
    ${grid}${xLabels}
    <path d="${path}" class="c-line"/>
    ${showMarkers ? pts.map((p) => `<circle cx="${x(p.k)}" cy="${y(p.lb)}" r="4" class="c-dot"/>`).join("") : `<circle cx="${x(last.k)}" cy="${y(last.lb)}" r="4" class="c-dot"/>`}
    <text x="${x(last.k) + 9}" y="${y(last.lb) + 4}" class="c-label">${last.lb} lb</text>
    <line class="c-cross" y1="${T}" y2="${H - B}" visibility="hidden"/>
    <circle class="c-hover" r="5" visibility="hidden"/>
    <rect x="${L - 10}" y="0" width="${W - L - R + 20}" height="${H}" fill="transparent" class="c-hit"/>
  </svg><div class="c-tip" hidden></div>`;

  const svg = el.querySelector("svg"), cross = el.querySelector(".c-cross"), hov = el.querySelector(".c-hover"), tip = el.querySelector(".c-tip");
  const show = (ev) => {
    const rect = svg.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    let best = pts[0];
    for (const p of pts) if (Math.abs(x(p.k) - mx) < Math.abs(x(best.k) - mx)) best = p;
    const bx = x(best.k), by = y(best.lb);
    cross.setAttribute("x1", bx); cross.setAttribute("x2", bx); cross.setAttribute("visibility", "visible");
    hov.setAttribute("cx", bx); hov.setAttribute("cy", by); hov.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.innerHTML = `<b>${best.lb} lb</b><span>${fmt(best.k)}</span>`;
    const tw = tip.offsetWidth;
    tip.style.left = Math.min(W - tw, Math.max(0, bx - tw / 2)) + "px";
    tip.style.top = Math.max(0, by - 52) + "px";
  };
  const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); hov.setAttribute("visibility", "hidden"); };
  svg.addEventListener("pointermove", show);
  svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointerleave", hide);
}

$("#view-progress").addEventListener("click", (e) => {
  if (e.target.id === "wLog") return logWeight();
  const del = e.target.closest("[data-wdel]");
  if (del) {
    state.weights[del.dataset.wdel] = { lb: null, u: Date.now() }; // kept as a marker so sync deletes it everywhere
    save();
    renderAll();
    return toast("Weight entry deleted");
  }
  const row = e.target.closest("[data-day]");
  if (row) { currentDay = row.dataset.day; showView("diary"); renderAll(); }
});
$("#view-progress").addEventListener("keydown", (e) => { if (e.target.id === "wLb" && e.key === "Enter") logWeight(); });

// ===================== Goals view =====================
function calcGoal(p) {
  const kg = p.lb * 0.4536, cm = (p.ft * 12 + p.inch) * 2.54;
  const bmr = 10 * kg + 6.25 * cm - 5 * p.age + (p.sex === "male" ? 5 : -161);
  const tdee = bmr * p.activity;
  const floor = p.sex === "male" ? 1500 : 1200;
  return { tdee, goal: Math.max(floor, Math.round((tdee + p.rate * 500) / 10) * 10) };
}

function renderGoals() {
  const g = state.goals, p = state.profile, mg = macroGoals();
  const sumPct = g.carbsPct + g.fatPct + g.proteinPct;
  const calc = calcGoal(p);
  const opt = (val, cur, label) => `<option value="${val}" ${String(val) === String(cur) ? "selected" : ""}>${label}</option>`;
  $("#view-goals").innerHTML = `
    <div class="card">
      <h3 class="card-title">Daily goals</h3>
      <div class="form">
        <label class="field"><span>Calories</span><input data-goal="cal" type="text" inputmode="numeric" value="${g.cal}"></label>
        <label class="field"><span>Carbs %</span><input data-goal="carbsPct" type="text" inputmode="numeric" value="${g.carbsPct}"><em data-mg="c">${r0(mg.c)} g</em></label>
        <label class="field"><span>Fat %</span><input data-goal="fatPct" type="text" inputmode="numeric" value="${g.fatPct}"><em data-mg="f">${r0(mg.f)} g</em></label>
        <label class="field"><span>Protein %</span><input data-goal="proteinPct" type="text" inputmode="numeric" value="${g.proteinPct}"><em data-mg="p">${r0(mg.p)} g</em></label>
        <label class="field"><span>Water (cups)</span><input data-goal="water" type="text" inputmode="numeric" value="${g.water}"></label>
      </div>
      <p class="warn" id="macroWarn" ${sumPct === 100 ? "hidden" : ""}>Your macro percentages add up to <span>${sumPct}</span>%. They should add up to 100%.</p>
    </div>

    <div class="card">
      <h3 class="card-title">Not sure? Calculate it</h3>
      <div class="form">
        <label class="field"><span>Sex</span><select data-prof="sex">${opt("female", p.sex, "Female")}${opt("male", p.sex, "Male")}</select></label>
        <label class="field"><span>Age</span><input data-prof="age" type="text" inputmode="numeric" value="${p.age}"></label>
        <label class="field"><span>Height</span><span class="pair"><input data-prof="ft" type="text" inputmode="numeric" value="${p.ft}"> ft <input data-prof="inch" type="text" inputmode="numeric" value="${p.inch}"> in</span></label>
        <label class="field"><span>Weight (lb)</span><input data-prof="lb" type="text" inputmode="decimal" value="${p.lb}"></label>
        <label class="field"><span>Activity</span><select data-prof="activity">
          ${opt(1.2, p.activity, "Not very active (desk job)")}
          ${opt(1.375, p.activity, "Lightly active")}
          ${opt(1.55, p.activity, "Active")}
          ${opt(1.725, p.activity, "Very active")}
        </select></label>
        <label class="field"><span>Goal</span><select data-prof="rate">
          ${opt(-2, p.rate, "Lose 2 lb / week")}
          ${opt(-1, p.rate, "Lose 1 lb / week")}
          ${opt(-0.5, p.rate, "Lose 0.5 lb / week")}
          ${opt(0, p.rate, "Maintain weight")}
          ${opt(0.5, p.rate, "Gain 0.5 lb / week")}
          ${opt(1, p.rate, "Gain 1 lb / week")}
        </select></label>
      </div>
      <p class="calc-result" id="calcResult"></p>
      <button class="primary-btn" id="useCalc"></button>
    </div>

    ${isStandalone() ? "" : `<div class="card install-card">
      <h3 class="card-title">📲 Put Floppy on your home screen</h3>
      ${installPrompt ? `<p class="hint">Install it like an app. It opens full-screen and works without internet.</p><button class="primary-btn" id="installApp">Install app</button>`
        : /iphone|ipad|ipod/i.test(navigator.userAgent)
          ? `<ol class="steps"><li>In Safari, tap the <b>Share</b> button (square with an arrow ↑).</li><li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open Floppy from the new icon. It works without internet.</li></ol>
             <p class="hint">On iPhone, the home screen app keeps its own data, separate from Safari. Turn on sync in the app (same GitHub code) or use Export / Import backup to bring your log over.</p>`
          : `<p class="hint">Open your browser menu (⋮) and choose <b>Install app</b> or <b>Add to Home screen</b>. It works without internet afterwards.</p>`}
    </div>`}

    <div class="card">
      <h3 class="card-title">Settings</h3>
      <div class="form">
        <label class="field col"><span>USDA API key (optional)</span>
          <input id="usdaKey" type="text" autocomplete="off" spellcheck="false" placeholder="Using shared demo key" value="${esc(state.settings.usdaKey)}">
        </label>
      </div>
      <p class="hint">Search works without this. The shared demo key allows about 30 searches an hour. A free personal key from api.data.gov/signup allows 1,000 an hour.</p>
    </div>

    <div class="card">
      <h3 class="card-title">Sync across devices</h3>
      <div id="syncBox">${syncBoxHtml()}</div>
    </div>

    <div class="card">
      <h3 class="card-title">Your data</h3>
      <p class="hint">${syncCfg ? "Saved on this device and synced to your GitHub account." : "Everything is saved on this device only."}</p>
      <div class="btn-row">
        <button class="ghost-btn" id="exportData">Export backup</button>
        <label class="ghost-btn">Import backup<input id="importData" type="file" accept="application/json" hidden></label>
      </div>
      <button class="danger-btn" id="resetData">Erase all data</button>
    </div>
  `;
  updateGoalsDerived();
}

// Update the computed numbers on the Goals page without re-rendering (keeps keyboard focus).
function updateGoalsDerived() {
  const root = $("#view-goals"), g = state.goals, mg = macroGoals(), calc = calcGoal(state.profile);
  root.querySelectorAll("[data-mg]").forEach((el) => { el.textContent = r0(mg[el.dataset.mg]) + " g"; });
  const sumPct = g.carbsPct + g.fatPct + g.proteinPct;
  $("#macroWarn", root).hidden = sumPct === 100;
  $("#macroWarn span", root).textContent = sumPct;
  $("#calcResult", root).innerHTML = `Maintenance ≈ <b>${r0(calc.tdee)}</b> cal/day → suggested goal <b>${calc.goal}</b> cal/day`;
  $("#useCalc", root).textContent = `Use ${calc.goal} cal as my goal`;
}

$("#view-goals").addEventListener("input", (e) => {
  if (e.target.dataset.goal || e.target.dataset.prof) e.target.dispatchEvent(new Event("change", { bubbles: true }));
});
$("#view-goals").addEventListener("change", (e) => {
  const t = e.target;
  if (t.dataset.goal) {
    state.goals[t.dataset.goal] = Math.max(0, r0(num(t.value, state.goals[t.dataset.goal])));
  } else if (t.dataset.prof) {
    state.profile[t.dataset.prof] = t.dataset.prof === "sex" ? t.value : num(t.value, state.profile[t.dataset.prof]);
  } else if (t.id === "usdaKey") {
    state.settings.usdaKey = t.value.trim();
    searchCache.clear();
    toast("Saved");
  } else if (t.id === "importData") {
    const file = t.files[0];
    if (!file) return;
    file.text().then((txt) => {
      try {
        const data = JSON.parse(txt);
        if (!data.days) throw new Error();
        state = normalize(data);
        save();
        renderAll();
        toast("Backup restored");
      } catch { toast("That file isn't a Floppy backup"); }
    });
    return;
  } else return;
  save();
  renderDiary();
  renderProgress();
  updateGoalsDerived();
});
$("#view-goals").addEventListener("click", (e) => {
  if (e.target.id === "useCalc") {
    state.goals.cal = calcGoal(state.profile).goal;
    save();
    renderAll();
    toast(`Goal set to ${state.goals.cal} cal`);
  } else if (e.target.id === "installApp" && installPrompt) {
    installPrompt.prompt();
    installPrompt.userChoice.finally(() => { installPrompt = null; renderGoals(); });
  } else if (e.target.id === "syncConnect") {
    connectSync($("#syncToken").value.trim());
  } else if (e.target.id === "syncNow") {
    runSync();
  } else if (e.target.id === "syncOff") {
    if (confirm("Turn off sync on this device? Your data stays here and on your other devices.")) { disconnectSync(); toast("Sync turned off"); }
  } else if (e.target.id === "exportData") {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `floppy-backup-${todayKey()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  } else if (e.target.id === "resetData") {
    if (confirm("Erase all your food logs, goals and custom foods on this device? This can't be undone." + (syncCfg ? " Sync will be turned off first, so your other devices keep their data." : ""))) {
      disconnectSync();
      state = defaults();
      rehash();
      save();
      renderAll();
      toast("All data erased");
    }
  }
});

// ===================== Sync =====================
let syncCfg = (() => { try { return JSON.parse(localStorage.getItem(SYNC_KEY)); } catch { return null; } })();
let syncTimer, syncPending = false, syncRunning = null, syncQueued = false, syncError = "", syncBusyMsg = "";
const saveSyncCfg = () => (syncCfg ? localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg)) : localStorage.removeItem(SYNC_KEY));

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " hr ago";
  return new Date(ms).toLocaleDateString();
}

function syncBoxHtml() {
  if (!syncCfg) {
    return `<p class="hint">Log on your phone and see it on your tablet or computer. Your data is saved to a private file in <b>your own GitHub account</b>. You need a free GitHub account.</p>
      <ol class="steps">
        <li>Open <a href="https://github.com/settings/tokens/new?scopes=gist&description=Floppy%20calorie%20tracker%20sync" target="_blank" rel="noopener">this GitHub page</a> (sign in if asked). The “gist” box is already ticked.</li>
        <li>Under <b>Expiration</b>, choose <b>No expiration</b> (or a long time).</li>
        <li>Scroll down, tap <b>Generate token</b>, and copy the code it shows (starts with <code>ghp_</code>).</li>
        <li>Paste it below. Do the same on each device (you can reuse the same code).</li>
      </ol>
      <div class="form"><label class="field col"><span>GitHub token</span><input id="syncToken" type="password" autocomplete="off" spellcheck="false" placeholder="ghp_…"></label></div>
      <button class="primary-btn" id="syncConnect">Turn on sync</button>
      <p class="hint" id="syncStatus">${esc(syncBusyMsg || syncError)}</p>`;
  }
  const status = syncBusyMsg || (syncError ? "⚠️ " + syncError : syncCfg.last ? "✓ Synced " + ago(syncCfg.last) : "Not synced yet");
  return `<p class="sync-on">Sync is on${syncCfg.login ? ` for <b>${esc(syncCfg.login)}</b>` : ""}.</p>
    <p class="hint" id="syncStatus">${esc(status)}</p>
    <div class="btn-row"><button class="ghost-btn" id="syncNow">Sync now</button><button class="ghost-btn" id="syncOff">Turn off</button></div>`;
}
function updateSyncBox() {
  const box = $("#syncBox");
  if (!box) return;
  const typing = document.activeElement && document.activeElement.id === "syncToken";
  if (typing) { const st = $("#syncStatus"); if (st) st.textContent = syncBusyMsg || syncError; return; }
  box.innerHTML = syncBoxHtml();
}

async function connectSync(token) {
  if (!token) return toast("Paste your GitHub token first");
  syncError = "";
  syncBusyMsg = "Connecting to GitHub…";
  updateSyncBox();
  try {
    const login = await whoAmI(token);
    syncBusyMsg = "Setting up your sync file…";
    updateSyncBox();
    const { id } = await findOrCreateGist(token, state);
    syncCfg = { token, gistId: id, login, last: 0 };
    saveSyncCfg();
    syncBusyMsg = "";
    updateSyncBox();
    await runSync();
    if (!syncError) toast("Sync is on");
  } catch (e) {
    syncBusyMsg = "";
    syncError = e.message || "Couldn't connect";
    updateSyncBox();
  }
}

function disconnectSync() {
  clearTimeout(syncTimer);
  syncCfg = null;
  syncError = "";
  saveSyncCfg();
  updateSyncBox();
}

function scheduleSync(delay = 2000) {
  if (!syncCfg) return;
  clearTimeout(syncTimer);
  syncPending = true;
  syncTimer = setTimeout(runSync, delay);
}

// Download the other devices' changes, merge, then upload the result.
async function runSync() {
  if (!syncCfg) return;
  if (syncRunning) { syncQueued = true; return syncRunning; }
  clearTimeout(syncTimer);
  syncPending = false;
  syncRunning = (async () => {
    const cfg = syncCfg;
    try {
      syncBusyMsg = "Syncing…";
      updateSyncBox();
      const remote = await readGist(cfg.token, cfg.gistId);
      const before = JSON.stringify(state);
      const merged = remote ? normalize(mergeStates(state, normalize(remote))) : state;
      if (syncCfg !== cfg) return; // turned off meanwhile
      if (JSON.stringify(merged) !== before) {
        state = merged;
        rehash();
        localStorage.setItem(STORE_KEY, JSON.stringify(state));
        renderDiary();
        renderProgress();
        if (!$("#view-goals").contains(document.activeElement)) renderGoals();
      }
      if (!remote || JSON.stringify(state) !== JSON.stringify(normalize(remote))) await writeGist(cfg.token, cfg.gistId, state);
      cfg.last = Date.now();
      syncError = "";
      saveSyncCfg();
    } catch (e) {
      syncError = e instanceof TypeError ? "Offline. Will try again later." : e.message || "Sync failed";
    } finally {
      syncBusyMsg = "";
      syncRunning = null;
      updateSyncBox();
      if (syncQueued) { syncQueued = false; scheduleSync(300); }
    }
  })();
  return syncRunning;
}

document.addEventListener("visibilitychange", () => {
  if (!syncCfg) return;
  if (document.visibilityState === "visible") runSync();
  else if (syncPending) runSync(); // leaving the app with unsynced changes: send them now
});
setInterval(() => { if (syncCfg && document.visibilityState === "visible") { if (!syncRunning) updateSyncBox(); } }, 30000);

// ===================== Offline & install =====================
let installPrompt = null;
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; renderGoals(); });
window.addEventListener("appinstalled", () => { installPrompt = null; renderGoals(); toast("Installed! Open Floppy from your home screen."); });

function updateOnline() {
  $("#offlineBar").hidden = navigator.onLine;
  if (navigator.onLine && syncCfg) runSync();
}
window.addEventListener("online", updateOnline);
window.addEventListener("offline", updateOnline);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch((e) => console.warn("Offline mode unavailable:", e)));
}

// ===================== Navigation =====================
function showView(name) {
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  document.querySelector(".topbar").classList.toggle("hidden", name !== "diary");
  window.scrollTo(0, 0);
}
document.querySelector(".tabbar").addEventListener("click", (e) => {
  const b = e.target.closest("[data-view]");
  if (b) showView(b.dataset.view);
});
$("#prevDay").addEventListener("click", () => { currentDay = shiftKey(currentDay, -1); renderDiary(); });
$("#nextDay").addEventListener("click", () => { currentDay = shiftKey(currentDay, 1); renderDiary(); });
$("#dateLabel").addEventListener("click", () => { currentDay = todayKey(); renderDiary(); });

function renderAll() {
  renderDiary();
  renderProgress();
  renderGoals();
}
renderAll();
$("#offlineBar").hidden = navigator.onLine;
if (syncCfg && navigator.onLine) runSync();
let resizeTimer;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(renderProgress, 200); });

// For tests / debugging in the console.
window.floppy = { get state() { return state; }, gramServings, runSync };
