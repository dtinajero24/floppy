// Sync across devices using a private (secret) GitHub Gist in the user's own account.
// Nothing goes to any server except GitHub's.

const API = "https://api.github.com";
const DESCRIPTION = "Floppy calorie tracker sync — do not edit";
const FILE = "floppy-data.json";

// Fields that win as a group: whichever device changed them most recently.
export const META_KEYS = ["goals", "profile", "settings", "savedMeals", "custom"];

async function gh(token, path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    cache: "no-store",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (res.status === 401) throw new Error("GitHub didn't accept that token. It may be wrong or expired.");
  if (res.status === 403 || res.status === 404) {
    const scopes = res.headers.get("x-oauth-scopes");
    if (scopes != null && !scopes.split(/,\s*/).includes("gist")) throw new Error("That token is missing the “gist” permission.");
  }
  if (!res.ok) throw new Error("GitHub error " + res.status);
  return res.status === 204 ? null : res.json();
}

export async function whoAmI(token) {
  const user = await gh(token, "/user");
  return user.login;
}

export async function findOrCreateGist(token, initialState) {
  for (let page = 1; page <= 10; page++) {
    const list = await gh(token, `/gists?per_page=100&page=${page}`);
    const hit = list.find((g) => g.description === DESCRIPTION && g.files && g.files[FILE]);
    if (hit) return { id: hit.id, created: false };
    if (list.length < 100) break;
  }
  const gist = await gh(token, "/gists", {
    method: "POST",
    body: JSON.stringify({ description: DESCRIPTION, public: false, files: { [FILE]: { content: JSON.stringify(initialState) } } }),
  });
  return { id: gist.id, created: true };
}

export async function readGist(token, id) {
  const gist = await gh(token, "/gists/" + id);
  const file = gist.files && gist.files[FILE];
  if (!file) return null;
  let text = file.content;
  if (file.truncated) {
    const res = await fetch(file.raw_url, { cache: "no-store" });
    if (!res.ok) throw new Error("Couldn't download synced data (" + res.status + ")");
    text = await res.text();
  }
  const data = JSON.parse(text); // throws on corrupt data, so we never overwrite it blindly
  if (!data || typeof data !== "object" || !data.days) throw new Error("Synced data looks damaged");
  return data;
}

export async function writeGist(token, id, state) {
  await gh(token, "/gists/" + id, { method: "PATCH", body: JSON.stringify({ files: { [FILE]: { content: JSON.stringify(state) } } }) });
}

// Combine two copies of the app data. Each day and each weight entry carries a "u"
// (updated-at) timestamp; the newer copy of each one wins. Settings, goals and saved
// meals win as a group by "metaU". Custom foods are never lost (they're merged).
export function mergeStates(local, remote) {
  const newer = (a = {}, b = {}) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) if (!out[k] || (v.u || 0) > (out[k].u || 0)) out[k] = v;
    return out;
  };
  const out = { ...local };
  out.days = newer(local.days, remote.days);
  out.weights = newer(local.weights, remote.weights);

  const remoteWins = (remote.metaU || 0) > (local.metaU || 0);
  if (remoteWins) {
    for (const k of META_KEYS) if (remote[k] !== undefined) out[k] = remote[k];
    out.metaU = remote.metaU;
  }
  const custom = [...(out.custom || [])];
  const seen = new Set(custom.map((f) => f.key));
  for (const f of [...(local.custom || []), ...(remote.custom || [])]) {
    if (!seen.has(f.key)) { custom.push(f); seen.add(f.key); }
  }
  out.custom = custom;

  const recent = [...(local.recent || [])];
  const seenR = new Set(recent.map((r) => r.food.key));
  for (const r of remote.recent || []) if (!seenR.has(r.food.key)) { recent.push(r); seenR.add(r.food.key); }
  out.recent = recent.slice(0, 40);
  return out;
}
