// ============================================================
//  Spánek a absence – PWA (vanilla JS, bez build kroku)
// ============================================================

const CFG = window.APP_CONFIG || {};

const MODE = CFG.MODE === "full" ? "full" : "tep";
const LS_TOKEN = "app_token";
const LS_KIND = "auth_kind";        // "device" = schválené zařízení, "token" = APP_TOKEN
const LS_DEVICE_KEY = "device_key"; // tajný klíč zařízení (generuje se v PWA)
const LS_PENDING = "device_pending";
const LS_CACHE = "data_cache";
const LS_RANGE = "sleep_range";
const nightCache = new Map(); // datum → podrobnosti noci (get-data?night=…)
const TZ = "Europe/Prague";

const state = {
  token: localStorage.getItem(LS_TOKEN),
  authKind: localStorage.getItem(LS_KIND) || "token",
  pairing: null, // {status, code, error}
  data: readCache(),
  loading: false,
  error: null,
  range: Number(localStorage.getItem(LS_RANGE)) === 30 ? 30 : 7,
  skipInstall: sessionStorage.getItem("skip_install") === "1",
};

const $main = document.getElementById("main");
const $tabbar = document.getElementById("tabbar");
const $navbar = document.getElementById("navbar");
const $navSmall = document.getElementById("navbar-small");
const $tooltip = document.getElementById("tooltip");
const $toast = document.getElementById("toast");

// ------------------------------------------------------------
//  Prostředí
// ------------------------------------------------------------
const isStandalone = () =>
  window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
const isIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// ------------------------------------------------------------
//  Formátování (česky)
// ------------------------------------------------------------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function fmtDur(min) {
  const m = Math.max(0, Math.round(min || 0));
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${r} min` : `${h} h`;
}
function fmtShort(min) {
  const m = Math.max(0, Math.round(min || 0));
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${String(r).padStart(2, "0")}` : `${h} h`;
}
const fmtNum = (n) => String(Math.round((n || 0) * 10) / 10).replace(".", ",");
const fmtHours = (n) => `${fmtNum(n)} h`;
const fmtPct = (p) => `${String(Math.round((p || 0) * 1000) / 10).replace(".", ",")} %`;

const timeFmt = new Intl.DateTimeFormat("cs-CZ", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const isoFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const fmtTime = (iso) => timeFmt.format(new Date(iso));
const todayPrague = () => isoFmt.format(new Date());

function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function dateObj(date) { return new Date(`${date}T12:00:00Z`); }
const wdShort = (date) => new Intl.DateTimeFormat("cs-CZ", { weekday: "short", timeZone: "UTC" }).format(dateObj(date));
const dayMonth = (date) => { const d = dateObj(date); return `${d.getUTCDate()}. ${d.getUTCMonth() + 1}.`; };
const fmtDateLong = (date) =>
  new Intl.DateTimeFormat("cs-CZ", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(dateObj(date));
const isWeekend = (date) => [0, 6].includes(dateObj(date).getUTCDay());
function fmtDateTime(iso) {
  const d = new Date(iso);
  const date = isoFmt.format(d);
  const prefix = date === todayPrague() ? "dnes" : date === addDays(todayPrague(), -1) ? "včera" : dayMonth(date);
  return `${prefix} ${fmtTime(iso)}`;
}

// minuty od půlnoci v Praze; pro průměr času usnutí počítáme od poledne (přes půlnoc)
function minutesOfDay(iso) {
  const [h, m] = timeFmt.format(new Date(iso)).split(":").map(Number);
  return h * 60 + m;
}
function avgClock(isoList, pivot = 720) {
  if (!isoList.length) return null;
  const vals = isoList.map((iso) => (minutesOfDay(iso) - pivot + 1440) % 1440);
  const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  const m = (avg + pivot) % 1440;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

// ------------------------------------------------------------
//  API
// ------------------------------------------------------------
async function api(path, { method = "GET", body } = {}) {
  if (!CFG.FUNCTIONS_URL || CFG.FUNCTIONS_URL.includes("TVUJ_PROJECT_REF")) {
    throw new Error("V souboru config.js chybí adresa Supabase (FUNCTIONS_URL).");
  }
  const res = await fetch(`${CFG.FUNCTIONS_URL.replace(/\/+$/, "")}/${path}`, {
    method,
    headers: {
      "x-device-token": state.authKind === "device" ? state.token || "" : "",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  let data = null;
  try { data = await res.json(); } catch { /* prázdná odpověď */ }
  if (!res.ok) {
    const err = new Error(data?.error || `Chyba serveru (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function readCache() {
  try { return JSON.parse(localStorage.getItem(LS_CACHE)); } catch { return null; }
}

async function load({ quiet = false } = {}) {
  if (!state.token || state.loading) return;
  state.loading = true;
  if (!quiet) setRefreshing(true);
  try {
    state.data = await api("get-data");
    nightCache.clear();
    state.data.loaded_at = new Date().toISOString();
    state.error = null;
    localStorage.setItem(LS_CACHE, JSON.stringify(state.data));
    syncPushSubscription().catch(() => {});
  } catch (e) {
    if (e.status === 401) {
      logout("Přístup tohoto zařízení byl zrušen. Požádej znovu.");
      return;
    }
    state.error = navigator.onLine === false ? "Jsi offline – zobrazuji uložená data." : e.message;
  } finally {
    state.loading = false;
    setRefreshing(false);
  }
  render();
}

function logout(msg) {
  localStorage.removeItem(LS_TOKEN);
  localStorage.removeItem(LS_KIND);
  localStorage.removeItem(LS_PENDING);
  if (state.authKind === "device") localStorage.removeItem(LS_DEVICE_KEY); // zrušený klíč už nepoužívej
  state.authKind = "token";
  state.pairing = null;
  localStorage.removeItem(LS_CACHE);
  state.token = null;
  state.data = null;
  render();
  if (msg) toast(msg);
}

// ------------------------------------------------------------
//  Push notifikace
// ------------------------------------------------------------
function b64ToBytes(b64url) {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const bin = atob((b64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function sameKey(buf, b64url) {
  if (!buf) return false;
  const a = new Uint8Array(buf), b = b64ToBytes(b64url);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Zavolat PŘÍMO z click handleru – iOS jinak dialog nezobrazí. */
async function enableNotifications() {
  if (!pushSupported()) return toast("Tento prohlížeč notifikace nepodporuje.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    render();
    return toast(perm === "denied"
      ? "Notifikace jsou zakázané. Povol je v Nastavení iPhonu → Oznámení → Spánek."
      : "Notifikace nebyly povoleny.");
  }
  try {
    await subscribe();
    toast("Notifikace jsou zapnuté ✔");
  } catch (e) {
    toast(`Přihlášení k notifikacím selhalo: ${e.message}`);
  }
  render();
}

async function subscribe() {
  const key = state.data?.push?.vapid_public_key;
  if (!key) throw new Error("server neposlal VAPID klíč (zkontroluj secrets)");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) {
    await sub.unsubscribe(); // VAPID klíč se změnil
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  }
  await api("subscribe-push", { method: "POST", body: sub.toJSON() });
  localStorage.setItem("push_synced", new Date().toISOString());
}

/** Při každém startu obnoví subscription na serveru (iOS ji občas vymění). */
async function syncPushSubscription() {
  if (!pushSupported() || Notification.permission !== "granted") return;
  const last = localStorage.getItem("push_synced");
  if (last && Date.now() - new Date(last).getTime() < 12 * 3600e3 && state.data?.push?.subscriptions > 0) return;
  await subscribe();
}

async function disableNotifications() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await api("subscribe-push", { method: "DELETE", body: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe();
    }
    localStorage.removeItem("push_synced");
    toast("Notifikace na tomto zařízení vypnuty.");
  } catch (e) {
    toast(e.message);
  }
  load({ quiet: true });
}

async function pushStatus() {
  if (!pushSupported()) return { code: "unsupported", text: "Nepodporováno" };
  if (Notification.permission === "denied") return { code: "denied", text: "Zakázáno" };
  if (Notification.permission !== "granted") return { code: "off", text: "Vypnuto" };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub ? { code: "on", text: "Zapnuto" } : { code: "nosub", text: "Povoleno, nepřihlášeno" };
  } catch {
    return { code: "nosub", text: "Povoleno, nepřihlášeno" };
  }
}

// ------------------------------------------------------------
//  UI pomocníci
// ------------------------------------------------------------
let toastTimer;
function toast(msg, ms = 3500) {
  $toast.textContent = msg;
  $toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($toast.hidden = true), ms);
}

function setRefreshing(on) {
  document.querySelectorAll("[data-action=refresh]").forEach((b) => {
    b.disabled = on;
    b.textContent = on ? "Načítám…" : "Obnovit";
  });
}

function largeTitle(title, right = "") {
  $navSmall.textContent = title;
  return `<h1 class="large-title"><span>${esc(title)}</span>${right}</h1>`;
}

function errorNotice() {
  if (!state.error) return "";
  return `<div class="notice"><div class="ic">⚠️</div><div><p>${esc(state.error)}</p>
    ${state.data?.loaded_at ? `<p>Data z ${esc(fmtDateTime(state.data.loaded_at))}</p>` : ""}</div></div>`;
}

const STAGES = [
  { key: "deep_min", cls: "deep", name: "Hluboký" },
  { key: "light_min", cls: "light", name: "Lehký" },
  { key: "rem_min", cls: "rem", name: "REM" },
  { key: "awake_min", cls: "awake", name: "Bdění" },
];
const hasStages = (n) => (n.deep_min || 0) + (n.light_min || 0) + (n.rem_min || 0) > 0;

function stageBar(n) {
  const total = STAGES.reduce((a, s) => a + (n[s.key] || 0), 0);
  if (!total) return "";
  const segs = STAGES.filter((s) => n[s.key] > 0)
    .map((s) => `<div class="${s.cls}" style="flex:${n[s.key]}" title="${s.name} ${fmtShort(n[s.key])}"></div>`).join("");
  const legend = STAGES.map((s) => `<div class="item"><span class="dot ${s.cls}"></span>${s.name}
      <span class="v">${fmtShort(n[s.key] || 0)}</span></div>`).join("");
  return `<div class="stage-bar" role="img" aria-label="Fáze spánku">${segs}</div><div class="legend">${legend}</div>`;
}

// ------------------------------------------------------------
//  Graf: skládané sloupce (SVG) s tooltipem
// ------------------------------------------------------------
const charts = new Map();

function roundedTop(x, yTop, w, h, r) {
  r = Math.min(r, h, w / 2);
  const yb = yTop + h;
  return `M${x},${yb}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yb}Z`;
}

/**
 * items: [{ label, dim, segments: [{cls|fill, value}], total, tip }]
 */
function drawBarChart(el, { items, height = 190, yStep, yFmt, avg, avgLabel, labelEvery = 1, ariaLabel }) {
  const W = Math.max(260, Math.floor(el.clientWidth));
  const padL = 32, padR = 4, padT = 16, padB = 22;
  const iw = W - padL - padR, ih = height - padT - padB;
  const maxVal = Math.max(yStep, avg || 0, ...items.map((i) => i.total || 0));
  const yMax = Math.ceil(maxVal / yStep) * yStep;
  const y = (v) => padT + ih - (v / yMax) * ih;
  const slot = iw / items.length;
  const bw = Math.max(4, Math.min(26, slot * 0.62));

  let s = `<svg class="chart" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="${esc(ariaLabel)}">`;
  for (let v = 0; v <= yMax; v += yStep) {
    s += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/>`;
    s += `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${yFmt(v)}</text>`;
  }
  s += `<rect class="hl" id="hl" x="0" y="${padT - 6}" width="${slot}" height="${ih + 6}" rx="6" visibility="hidden"/>`;

  items.forEach((it, i) => {
    const x = padL + slot * i + (slot - bw) / 2;
    let base = 0;
    const segs = it.segments.filter((sg) => sg.value > 0);
    segs.forEach((sg, k) => {
      const yTop = y(base + sg.value), yBot = y(base) - (k > 0 ? 2 : 0); // 2px mezera mezi segmenty
      const h = Math.max(0, yBot - yTop);
      base += sg.value;
      if (h <= 0) return;
      const style = sg.cls ? `fill:var(--st-${sg.cls})` : `fill:${sg.fill}`;
      s += k === segs.length - 1
        ? `<path d="${roundedTop(x, yTop, bw, h, 4)}" style="${style}"/>`
        : `<rect x="${x}" y="${yTop}" width="${bw}" height="${h}" style="${style}"/>`;
    });
    // popisky zarovnané od konce, aby byl vždy vidět dnešek
    if ((items.length - 1 - i) % labelEvery === 0) {
      s += `<text x="${padL + slot * i + slot / 2}" y="${height - 6}" text-anchor="middle"${it.dim ? ' opacity="0.55"' : ""}>${esc(it.label)}</text>`;
    }
  });

  if (avg) {
    s += `<line class="avg" x1="${padL}" x2="${W - padR}" y1="${y(avg)}" y2="${y(avg)}"/>`;
    s += `<text class="avg-label" x="${W - padR}" y="${y(avg) - 5}" text-anchor="end">${esc(avgLabel)}</text>`;
  }
  items.forEach((_, i) => {
    s += `<rect class="hit" data-i="${i}" x="${padL + slot * i}" y="0" width="${slot}" height="${height}"/>`;
  });
  s += "</svg>";
  el.innerHTML = s;

  const svg = el.querySelector("svg");
  const hl = svg.querySelector("#hl");
  const show = (ev) => {
    const t = ev.target.closest?.(".hit");
    if (!t) return;
    const i = Number(t.dataset.i);
    hl.setAttribute("x", padL + slot * i);
    hl.setAttribute("visibility", "visible");
    $tooltip.innerHTML = items[i].tip;
    $tooltip.hidden = false;
    const r = t.getBoundingClientRect();
    const tw = $tooltip.offsetWidth, th = $tooltip.offsetHeight;
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(8, Math.min(window.innerWidth - tw - 8, left));
    const top = Math.max(8, svg.getBoundingClientRect().top - th - 6);
    $tooltip.style.left = `${left}px`;
    $tooltip.style.top = `${top}px`;
  };
  const hide = () => { hl.setAttribute("visibility", "hidden"); $tooltip.hidden = true; };
  svg.addEventListener("pointermove", show);
  svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
  charts.set(el, hide);
}

document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest?.(".chart")) { $tooltip.hidden = true; charts.forEach((h) => h()); }
}, { passive: true });
window.addEventListener("scroll", () => {
  $tooltip.hidden = true;
  $navbar.classList.toggle("scrolled", window.scrollY > 30);
}, { passive: true });

function tipRow(cls, name, val) {
  return `<div class="tr">${cls ? `<span class="dot ${cls}"></span>` : ""}${esc(name)}<span class="v">${esc(val)}</span></div>`;
}

// ------------------------------------------------------------
//  Obrazovky
// ------------------------------------------------------------
const ALL_ROUTES = {
  dnes: { title: "Dnes", render: viewToday },
  spanek: { title: "Spánek", render: viewSleep },
  absence: { title: "Absence", render: viewAbsence },
  tep: { title: "Tep", render: viewHeart },
  nastaveni: { title: "Nastavení", render: viewSettings },
};
const MODE_ROUTES = {
  tep: ["tep", "spanek", "absence", "nastaveni"],
  full: ["dnes", "spanek", "absence", "tep", "nastaveni"],
};
const ROUTES = Object.fromEntries((MODE_ROUTES[MODE] || MODE_ROUTES.full).map((k) => [k, ALL_ROUTES[k]]));
const DEFAULT_ROUTE = Object.keys(ROUTES)[0];
const route = () => (ROUTES[location.hash.slice(1)] ? location.hash.slice(1) : DEFAULT_ROUTE);
$tabbar.querySelectorAll("a").forEach((a) => { a.hidden = !ROUTES[a.dataset.tab]; });

async function render() {
  $tooltip.hidden = true;
  charts.clear();

  // Bez tokenu: na iPhonu nejdřív návod k přidání na plochu, pak přihlášení
  if (!state.token) {
    $tabbar.hidden = true;
    $main.innerHTML = isIOS() && !isStandalone() && !state.skipInstall ? viewInstall(true) : viewLogin();
    bindLogin();
    return;
  }

  $tabbar.hidden = false;
  const r = route();
  $tabbar.querySelectorAll("a").forEach((a) => a.classList.toggle("active", a.dataset.tab === r));
  if (!state.data) {
    $main.innerHTML = largeTitle(ROUTES[r].title) + (state.error ? errorNotice() : `<div class="loading">Načítám…</div>`);
    return;
  }
  await ROUTES[r].render();
}

// ---------- Návod: Přidat na plochu ----------
const SHARE_ICON = `<svg class="ios-share" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-label="Sdílet"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>`;

function installSteps() {
  return `<ol class="steps">
    <li><span>Otevři tuto stránku v <b>Safari</b>.</span></li>
    <li><span>Klepni na <b>Sdílet</b> ${SHARE_ICON} dole v liště.</span></li>
    <li><span>Vyber <b>Přidat na plochu</b> a potvrď <b>Přidat</b>.</span></li>
    <li><span>Otevři aplikaci <b>Spánek</b> z plochy a požádej tam o přístup.</span></li>
  </ol>`;
}

function viewInstall(withSkip) {
  $navSmall.textContent = "Instalace";
  return `${largeTitle("Přidej na plochu")}
    <div class="card">
      <p style="margin-top:0">Aplikace se používá z plochy iPhonu – přístup se schvaluje pro aplikaci na ploše.</p>
      ${installSteps()}
    </div>
    <p class="section-footer">Pozor: aplikace na ploše má vlastní úložiště, o přístup proto požádej až v ní.</p>
    ${withSkip ? `<div style="margin-top:20px"><button class="btn secondary" id="skip-install">Pokračovat v prohlížeči</button></div>` : ""}`;
}

// ---------- Přihlášení: schválení zařízení z Android aplikace ----------
function deviceKey() {
  let k = localStorage.getItem(LS_DEVICE_KEY);
  if (!k) {
    const b = crypto.getRandomValues(new Uint8Array(32));
    k = btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    localStorage.setItem(LS_DEVICE_KEY, k);
  }
  return k;
}

function defaultDeviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Mac/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return "Zařízení";
}

async function deviceAuth(body, withKey) {
  const res = await fetch(`${CFG.FUNCTIONS_URL.replace(/\/+$/, "")}/device-auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(withKey ? { "x-device-token": deviceKey() } : {}) },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Chyba serveru (${res.status})`);
  return data;
}

let pairTimer = null;
function stopPairPolling() { clearTimeout(pairTimer); pairTimer = null; }

async function pollPairing() {
  stopPairPolling();
  if (state.token || !localStorage.getItem(LS_PENDING)) return;
  try {
    const r = await deviceAuth({ action: "status" }, true);
    if (r.status === "approved") {
      localStorage.removeItem(LS_PENDING);
      state.token = deviceKey();
      state.authKind = "device";
      localStorage.setItem(LS_TOKEN, state.token);
      localStorage.setItem(LS_KIND, "device");
      state.pairing = null;
      location.hash = `#${DEFAULT_ROUTE}`;
      toast("Zařízení schváleno ✓");
      render();
      load();
      return;
    }
    if (r.status === "denied" || r.status === "revoked") {
      localStorage.removeItem(LS_PENDING);
      localStorage.removeItem(LS_DEVICE_KEY);
      state.pairing = { status: "denied" };
      render();
      return;
    }
    if (r.status === "expired" || r.status === "unknown") {
      localStorage.removeItem(LS_PENDING);
      state.pairing = { status: "expired" };
      render();
      return;
    }
    if (!state.pairing || state.pairing.code !== r.code) { state.pairing = { status: "pending", code: r.code }; render(); }
  } catch { /* offline – zkusíme znovu */ }
  pairTimer = setTimeout(pollPairing, document.visibilityState === "visible" ? 3000 : 15000);
}

function viewLogin() {
  const p = state.pairing;
  const pending = localStorage.getItem(LS_PENDING) && p?.code;
  let card;
  if (pending) {
    card = `<div class="card" style="text-align:center">
        <h2>Čeká na schválení</h2>
        <div class="hero" style="letter-spacing:3px;margin:8px 0">${esc(p.code)}</div>
        <p class="muted" style="margin:0 0 14px;font-size:15px">Otevři v telefonu aplikaci <b>Spánek sync</b> → <b>Zařízení</b>
          a schval žádost se stejným kódem. Tahle stránka se pak přihlásí sama.</p>
        <div class="loading" style="padding:4px">Čekám…</div>
        <button class="btn secondary" id="pair-cancel" style="margin-top:12px">Zrušit</button>
      </div>
      <p class="section-footer">Žádost platí 15 minut.</p>`;
  } else {
    const note = p?.status === "denied" ? `<div class="notice">Žádost byla zamítnuta.</div>`
      : p?.status === "expired" ? `<div class="notice">Žádost vypršela – požádej znovu.</div>`
      : p?.error ? `<div class="notice">${esc(p.error)}</div>` : "";
    card = `${note}<div class="card">
        <p style="margin-top:0">Toto zařízení zatím nemá přístup. Pošli žádost a schval ji v Android aplikaci <b>Spánek sync</b>.</p>
        <form id="pair-form" autocomplete="off">
          <input class="text" id="dev-name" maxlength="40" value="${esc(defaultDeviceName())}" placeholder="Název zařízení"
            style="background:var(--card-2)" required>
          <div style="height:12px"></div>
          <button class="btn" type="submit">Požádat o přístup</button>
        </form>
      </div>`;
  }
  return `${largeTitle("Přihlášení")}
    ${card}
`;
}

function bindLogin() {
  document.getElementById("skip-install")?.addEventListener("click", () => {
    state.skipInstall = true;
    sessionStorage.setItem("skip_install", "1");
    render();
  });

  const pair = document.getElementById("pair-form");
  pair?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = pair.querySelector("button");
    btn.disabled = true; btn.textContent = "Odesílám…";
    try {
      const r = await deviceAuth({ action: "request", token: deviceKey(), name: pair.querySelector("#dev-name").value.trim() });
      localStorage.setItem(LS_PENDING, "1");
      state.pairing = { status: r.status, code: r.code };
      render();
      pollPairing();
    } catch (err) {
      state.pairing = { error: err.message };
      render();
    }
  });
  document.getElementById("pair-cancel")?.addEventListener("click", () => {
    stopPairPolling();
    localStorage.removeItem(LS_PENDING);
    state.pairing = null;
    render();
  });
  if (localStorage.getItem(LS_PENDING) && !pairTimer) pollPairing();

}

// ---------- a) Dnes ----------
function viewToday() {
  const d = state.data;
  const today = todayPrague();
  const nights = d.sleep || [];
  const last = nights[nights.length - 1];
  const a = d.absence;

  let sleepCard;
  if (!last) {
    sleepCard = `<div class="card"><h2>Poslední noc</h2><div class="muted">Zatím žádná data o spánku. Odešli je z aplikace v telefonu.</div></div>`;
  } else {
    const isToday = last.date === today;
    sleepCard = `
      ${isToday ? "" : `<div class="notice"><div class="ic">🌙</div><div><p>Data o dnešní noci zatím nedorazila.</p>
        <p>Zobrazuji noc na ${esc(wdShort(last.date))} ${esc(dayMonth(last.date))}</p></div></div>`}
      <div class="card">
        <h2>${isToday ? "Dnešní noc" : "Poslední noc"}</h2>
        <div class="hero">${heroDur(last.total_min)}</div>
        <div class="sub">Usnutí <b class="tnum">${fmtTime(last.start_at)}</b> · probuzení <b class="tnum">${fmtTime(last.end_at)}</b></div>
        ${stageBar(last)}
      </div>`;
  }

  let absCard;
  if (!a) {
    absCard = `<div class="card"><h2>Absence</h2><div class="muted">Zatím nestaženo. Absence se stahuje ve všední dny v 15:55.</div></div>`;
  } else {
    const fresh = a.date === today;
    const t = a.today;
    absCard = `<div class="card">
        <h2>${fresh ? "Absence dnes" : `Absence (${esc(dayMonth(a.date))})`}</h2>
        ${fresh || t.hours ? `<div class="hero">${fmtNum(t.hours)}<span class="unit">h</span></div>
        <div class="sub">omluveno ${t.excused} · neomluveno ${t.unexcused}${t.unsolved ? ` · neřešeno ${t.unsolved}` : ""}${t.late ? ` · pozdě ${t.late}×` : ""}${t.soon ? ` · dříve ${t.soon}×` : ""}</div>`
        : `<div class="muted">Dnešní absence se stáhne v 15:55${isWeekend(today) ? " (o víkendu ne)" : ""}.</div>`}
        ${a.school_day === false && fresh ? `<div class="sub"><span class="badge neutral">Dnes není vyučování</span></div>` : ""}
      </div>
      <div class="list">
        <a class="row" href="#absence"><span class="title">Celkem za pololetí</span><span class="value">${fmtHours(a.totals.hours)}</span></a>
        <a class="row" href="#absence"><span class="title">Neomluveno</span><span class="value">${fmtHours(a.totals.unexcused)}</span></a>
      </div>
      <p class="section-footer">Staženo ${esc(fmtDateTime(a.fetched_at))}</p>`;
  }

  $main.innerHTML = `${largeTitle("Dnes", `<small>${esc(fmtDateLong(today))}</small>`)}
    ${errorNotice()}
    ${sleepCard}
    <div class="section-header">Škola</div>
    ${absCard}`;
}

function heroDur(min) {
  const m = Math.round(min || 0), h = Math.floor(m / 60), r = m % 60;
  return h ? `${h}<span class="unit">h</span>${r ? `${r}<span class="unit">min</span>` : ""}` : `${r}<span class="unit">min</span>`;
}

// ---------- b) Spánek ----------
const stageOf = Object.fromEntries(STAGES.map((x) => [x.cls, x]));
const sleepEfficiency = (n) => Math.min(1, n.total_min / ((new Date(n.end_at) - new Date(n.start_at)) / 60000));

/** Ukazatele, které jdou spočítat jen z průběhu fází. */
function stageFacts(stages) {
  // sousední úseky stejné fáze = jeden úsek
  const runs = [];
  for (const [a, b, st] of stages) {
    const last = runs[runs.length - 1];
    if (last && last.st === st && a - last.b < 60) last.b = b; else runs.push({ a, b, st });
  }
  const first = runs.findIndex((x) => x.st !== "awake");
  const lastSleep = runs.length - 1 - [...runs].reverse().findIndex((x) => x.st !== "awake");
  const wakes = runs.filter((x, i) => x.st === "awake" && i > first && i < lastSleep).length;
  // cyklus končí REM spánkem; REM úseky do 20 minut od sebe patří k jednomu
  let cycles = 0, remEnd = -Infinity;
  for (const x of runs) if (x.st === "rem") { if (x.a - remEnd > 1200) cycles++; remEnd = x.b; }
  return { latency: first > 0 ? runs[first].a / 60 : 0, wakes, cycles };
}

/** Popisky osy: začátek, konec a celé hodiny mezi nimi. */
function nightTicks(start, end) {
  const H = 3600e3, every = end - start > 6 * H ? 2 * H : H;
  const out = [{ t: start, anchor: "start" }];
  for (let t = Math.ceil(start / H) * H; t < end; t += every) {
    if (t - start > 0.12 * (end - start) && end - t > 0.12 * (end - start)) out.push({ t, anchor: "middle" });
  }
  out.push({ t: end, anchor: "end" });
  return out.map((k) => ({ ...k, label: fmtTime(new Date(k.t).toISOString()) }));
}

/** Průběh fází: čtyři řádky, bdění nahoře a hluboký spánek dole (jako v Samsung Health). */
function drawHypnogram(el, { stages, start, end }) {
  const W = Math.max(260, Math.floor(el.clientWidth));
  const rows = ["awake", "rem", "light", "deep"];
  const padL = 58, padR = 4, rowH = 30, padB = 22, height = rows.length * rowH + padB;
  const iw = W - padL - padR;
  const x = (sec) => padL + Math.min(1, (sec * 1000) / (end - start)) * iw;
  const at = (sec) => fmtTime(new Date(start + sec * 1000).toISOString());

  let s = `<svg class="chart" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="Průběh fází spánku během noci">`;
  rows.forEach((k, i) => {
    s += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${(i + 1) * rowH}" y2="${(i + 1) * rowH}"/>`;
    s += `<text x="0" y="${i * rowH + rowH / 2 + 4}">${stageOf[k].name}</text>`;
  });
  stages.forEach(([a, b, st], i) => {
    const row = rows.indexOf(st);
    if (i > 0 && stages[i - 1][2] !== st) {
      const prev = rows.indexOf(stages[i - 1][2]);
      s += `<line class="grid" x1="${x(a)}" x2="${x(a)}" y1="${(Math.min(prev, row) + 0.5) * rowH}" y2="${(Math.max(prev, row) + 0.5) * rowH}"/>`;
    }
    s += `<rect x="${x(a)}" y="${row * rowH + 6}" width="${Math.max(2, x(b) - x(a))}" height="${rowH - 12}" rx="2" style="fill:var(--st-${st})"/>`;
  });
  s += nightTicks(start, end).map((k) => `<text x="${padL + ((k.t - start) / (end - start)) * iw}" y="${height - 6}" text-anchor="${k.anchor}">${k.label}</text>`).join("");
  s += `<rect class="hit" x="${padL}" y="0" width="${iw}" height="${height}"/></svg>`;
  el.innerHTML = s;

  const svg = el.querySelector("svg");
  const show = (ev) => {
    const r = svg.getBoundingClientRect();
    const sec = ((ev.clientX - r.left - padL) / iw) * ((end - start) / 1000);
    const hit = stages.find(([a, b]) => sec >= a && sec < b);
    if (!hit) { $tooltip.hidden = true; return; }
    placeTip(`<b>${stageOf[hit[2]].name} · ${fmtDur(Math.max(1, Math.round((hit[1] - hit[0]) / 60)))}</b><br><span class="muted">${at(hit[0])} → ${at(hit[1])}</span>`, ev.clientX, svg);
  };
  const hide = () => { $tooltip.hidden = true; };
  svg.addEventListener("pointermove", show);
  svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
  charts.set(el, hide);
}

/** Řady měřené během noci; zobrazí se jen ty, které telefon poslal. */
const NIGHT_SERIES = [
  { key: "spo2", title: "Kyslík v krvi", unit: "%", step: 5, pad: 1, max: 100 },
  { key: "resp", title: "Dechová frekvence", unit: "dechů/min", step: 2, pad: 1 },
  { key: "hrv", title: "Variabilita tepu (HRV)", unit: "ms", step: 20, pad: 5 },
  { key: "skin_temp", title: "Teplota kůže", unit: "°C", step: 1, pad: 0.3 },
];

function seriesScale(values, { step, pad, max = Infinity }) {
  const lo = Math.floor((Math.min(...values) - pad) / step) * step;
  let hi = Math.min(max, Math.ceil((Math.max(...values) + pad) / step) * step);
  if (hi <= lo) hi = lo + step;
  return { lo, hi, step: hi - lo > step * 6 ? step * 2 : step };
}

/** Karta vybrané noci. Souhrn je hned, podrobnosti se dočtou ze serveru. */
async function renderNight() {
  const el = document.getElementById("night");
  const nights = state.data.sleep || [];
  if (!el || !nights.length) return;
  let i = nights.findIndex((n) => n.date === state.night);
  if (i < 0) i = nights.length - 1;
  const n = nights[i];

  const tile = (k, v, unit = "", note = "") =>
    `<div class="stat"><div class="k">${k}</div><div class="v">${v}${unit ? `<small> ${unit}</small>` : ""}</div>${note ? `<div class="k">${note}</div>` : ""}</div>`;
  const tiles = (f) => [
    tile("Efektivita", fmtPct(sleepEfficiency(n)), "", "spánek z doby v posteli"),
    f ? tile("Usnutí za", fmtNum(Math.round(f.latency)), "min") : "",
    f ? tile("Probuzení", f.wakes, "×") : "",
    f ? tile("Cykly spánku", f.cycles, "", "odhad podle REM") : "",
    n.hr_avg != null ? tile("Tep", Math.round(n.hr_avg), "tepů/min", `${n.hr_min}–${n.hr_max}`) : "",
    n.spo2_avg != null ? tile("Kyslík v krvi", fmtNum(n.spo2_avg), "%", `nejméně ${fmtNum(n.spo2_min)} %`) : "",
    n.resp_avg != null ? tile("Dech", fmtNum(n.resp_avg), "dechů/min") : "",
    n.hrv_avg != null ? tile("HRV", Math.round(n.hrv_avg), "ms") : "",
    n.skin_temp_avg != null ? tile("Teplota kůže", fmtNum(n.skin_temp_avg), "°C") : "",
  ].join("");

  el.innerHTML = `
    <div class="card">
      <div class="night-nav">
        <button type="button" data-step="-1" aria-label="Předchozí noc" ${i === 0 ? "disabled" : ""}>‹</button>
        <h2>${esc(wdShort(n.date))} ${esc(dayMonth(n.date))}</h2>
        <button type="button" data-step="1" aria-label="Další noc" ${i === nights.length - 1 ? "disabled" : ""}>›</button>
      </div>
      <div class="night-head">
        <div><div class="hero">${heroDur(n.total_min)}</div><div class="sub">${fmtTime(n.start_at)} → ${fmtTime(n.end_at)}</div></div>
        ${n.score != null ? `<div class="score"><div class="hero">${n.score}</div><div class="sub">skóre ze 100</div></div>` : ""}
      </div>
      <div id="hypno" style="margin-top:14px"></div>
      ${hasStages(n) ? stageBar(n) : ""}
    </div>
    <div class="stats" id="night-tiles">${tiles(null)}</div>
    <div id="night-charts"><div class="loading">Načítám podrobnosti…</div></div>`;

  el.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => {
    state.night = nights[i + Number(b.dataset.step)].date;
    renderNight();
  }));

  let d = nightCache.get(n.date);
  if (!d) {
    try {
      d = await api(`get-data?night=${n.date}`);
      nightCache.set(n.date, d);
    } catch (e) {
      const box = el.querySelector("#night-charts");
      if (box && el.isConnected && (state.night || nights[nights.length - 1].date) === n.date) {
        box.innerHTML = `<div class="empty">Podrobnosti se nepodařilo načíst. ${esc(e.message)}</div>`;
      }
      return;
    }
    // mezitím mohl uživatel přepnout noc nebo záložku
    if (!el.isConnected || (state.night || nights[nights.length - 1].date) !== n.date) return;
  }

  const start = new Date(d.start_at).getTime(), end = new Date(d.end_at).getTime();
  const det = d.details || {};
  const stages = det.stages || [];
  if (stages.length) {
    drawHypnogram(el.querySelector("#hypno"), { stages, start, end });
    el.querySelector("#night-tiles").innerHTML = tiles(stageFacts(stages));
  }

  const heart = (d.heart || []).map((p) => ({ t: Math.max(start, new Date(p.time).getTime()), avg: p.avg, min: p.min, max: p.max }));
  const series = NIGHT_SERIES.filter((x) => (det[x.key] || []).length >= 3);
  const missing = NIGHT_SERIES.filter((x) => !(det[x.key] || []).length).map((x) => x.title.toLowerCase());
  el.querySelector("#night-charts").innerHTML = [
    heart.length > 1 ? `<div class="card"><h2>Tep během noci</h2><div id="nc-heart"></div></div>` : "",
    ...series.map((x) => `<div class="card"><h2>${x.title} <span class="muted">(${x.unit})</span></h2><div id="nc-${x.key}"></div></div>`),
    missing.length || !stages.length ? `<p class="section-footer" style="margin-bottom:12px">Pro tuhle noc chybí: ${esc([...(stages.length ? [] : ["průběh fází"]), ...missing].join(", "))}.</p>` : "",
  ].join("");

  const ticks = nightTicks(start, end);
  if (heart.length > 1) {
    drawLineChart(el.querySelector("#nc-heart"), { points: heart, start, end, ticks, height: 170, ariaLabel: "Tep během noci" });
  }
  for (const x of series) {
    const points = det[x.key].map(([sec, v]) => ({ t: start + sec * 1000, avg: v, min: v, max: v }));
    drawLineChart(el.querySelector(`#nc-${x.key}`), {
      points, start, end, ticks, height: 150, ariaLabel: `${x.title} během noci`,
      scale: seriesScale(points.map((p) => p.avg), x),
      tip: (p) => `<b>${fmtTime(new Date(p.t).toISOString())} · ${fmtNum(p.avg)} ${x.unit}</b>`,
    });
  }
}

function viewSleep() {
  const nights = state.data.sleep || [];
  const today = todayPrague();
  const range = state.range;
  const byDate = new Map(nights.map((n) => [n.date, n]));
  const days = Array.from({ length: range }, (_, i) => addDays(today, i - range + 1));
  const inRange = days.map((d) => byDate.get(d)).filter(Boolean);

  const avg = inRange.length ? inRange.reduce((a, n) => a + n.total_min, 0) / inRange.length : 0;
  const avgOf = (k) => inRange.length ? inRange.reduce((a, n) => a + (n[k] || 0), 0) / inRange.length : 0;
  const best = inRange.reduce((b, n) => (!b || n.total_min > b.total_min ? n : b), null);
  const worst = inRange.reduce((b, n) => (!b || n.total_min < b.total_min ? n : b), null);
  const withSt = inRange.filter(hasStages);

  // průměr jen z nocí, které údaj mají
  const avgTile = (name, key, unit, fmt = fmtNum) => {
    const v = inRange.map((n) => n[key]).filter((x) => x != null);
    if (!v.length) return "";
    return `<div class="stat"><div class="k">${name} Ø</div><div class="v">${fmt(v.reduce((a, x) => a + x, 0) / v.length)}${unit ? `<small> ${unit}</small>` : ""}</div></div>`;
  };

  const seg = (v) => `<button data-range="${v}" aria-pressed="${range === v}">${v} dní</button>`;
  const nightLabel = (n) => `${wdShort(n.date)} ${dayMonth(n.date)}`;

  $main.innerHTML = `${largeTitle("Spánek")}
    ${errorNotice()}
    <div id="night"></div>
    <div class="section-header">Přehled</div>
    <div class="segmented" role="group" aria-label="Období">${seg(7)}${seg(30)}</div>
    ${inRange.length ? `
    <div class="card">
      <h2>Průměrně za noc</h2>
      <div class="hero">${heroDur(avg)}</div>
      <div class="sub">${inRange.length} ${inRange.length === 1 ? "noc" : inRange.length < 5 ? "noci" : "nocí"} z ${range} dní</div>
      <div id="sleep-chart" style="margin-top:12px"></div>
      <div class="legend" style="margin-top:8px">${STAGES.map((s) => `<div class="item"><span class="dot ${s.cls}"></span>${s.name}<span class="v">Ø ${fmtShort(avgOf(s.key))}</span></div>`).join("")}</div>
      <details class="table-view"><summary>Zobrazit tabulku</summary>
        <table><thead><tr><th>Noc</th><th>Celkem</th><th>Hlub.</th><th>Leh.</th><th>REM</th><th>Bdění</th></tr></thead><tbody>
        ${[...inRange].reverse().map((n) => `<tr><td>${esc(nightLabel(n))}</td><td>${fmtShort(n.total_min)}</td><td>${fmtShort(n.deep_min)}</td><td>${fmtShort(n.light_min)}</td><td>${fmtShort(n.rem_min)}</td><td>${fmtShort(n.awake_min)}</td></tr>`).join("")}
        </tbody></table></details>
    </div>
    <div class="stats">
      <div class="stat"><div class="k">Usínání Ø</div><div class="v">${avgClock(inRange.map((n) => n.start_at))}</div></div>
      <div class="stat"><div class="k">Probouzení Ø</div><div class="v">${avgClock(inRange.map((n) => n.end_at), 0)}</div></div>
      <div class="stat"><div class="k">Efektivita Ø</div><div class="v">${fmtPct(inRange.reduce((a, n) => a + sleepEfficiency(n), 0) / inRange.length)}</div></div>
      ${avgTile("Skóre", "score", "")}
      ${avgTile("Tep ve spánku", "hr_avg", "tepů/min", Math.round)}
      ${avgTile("Kyslík", "spo2_avg", "%")}
      ${avgTile("Dech", "resp_avg", "dechů/min")}
      ${avgTile("HRV", "hrv_avg", "ms", Math.round)}
      ${avgTile("Teplota kůže", "skin_temp_avg", "°C")}
      <div class="stat"><div class="k">Hluboký Ø</div><div class="v">${withSt.length ? fmtShort(withSt.reduce((a, n) => a + n.deep_min, 0) / withSt.length) : "–"}</div></div>
      <div class="stat"><div class="k">REM Ø</div><div class="v">${withSt.length ? fmtShort(withSt.reduce((a, n) => a + n.rem_min, 0) / withSt.length) : "–"}</div></div>
    </div>
    <div class="list">
      <div class="row"><span class="title">Nejlepší noc<span class="note">${esc(nightLabel(best))} · ${fmtTime(best.start_at)} → ${fmtTime(best.end_at)}</span></span><span class="value">${fmtDur(best.total_min)}</span></div>
      <div class="row"><span class="title">Nejhorší noc<span class="note">${esc(nightLabel(worst))} · ${fmtTime(worst.start_at)} → ${fmtTime(worst.end_at)}</span></span><span class="value">${fmtDur(worst.total_min)}</span></div>
    </div>
    <div class="section-header">Noci</div>
    <div class="list">
      ${[...inRange].reverse().slice(0, range === 7 ? 7 : 30).map((n) => `
        <button type="button" class="row" data-night="${n.date}"><span class="title">${esc(nightLabel(n))}<span class="note">${fmtTime(n.start_at)} → ${fmtTime(n.end_at)}${hasStages(n) ? ` · hluboký ${fmtShort(n.deep_min)} · REM ${fmtShort(n.rem_min)}` : ""}</span></span>
        <span class="value">${fmtShort(n.total_min)}${n.score != null ? ` · ${n.score}` : ""} ›</span></button>`).join("")}
    </div>` : `<div class="empty">Za posledních ${range} dní nejsou žádná data o spánku.</div>`}`;

  $main.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => {
    state.range = Number(b.dataset.range);
    localStorage.setItem(LS_RANGE, String(state.range));
    render();
  }));

  $main.querySelectorAll("[data-night]").forEach((b) => b.addEventListener("click", () => {
    state.night = b.dataset.night;
    renderNight();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }));
  renderNight();

  const el = document.getElementById("sleep-chart");
  if (el) {
    drawBarChart(el, {
      ariaLabel: `Délka spánku za posledních ${range} dní`,
      yStep: 120,
      yFmt: (v) => `${v / 60} h`,
      avg,
      avgLabel: `Ø ${fmtShort(avg)}`,
      labelEvery: range === 7 ? 1 : 5,
      items: days.map((date) => {
        const n = byDate.get(date);
        const label = range === 7 ? wdShort(date) : dayMonth(date);
        if (!n) return { label, dim: true, total: 0, segments: [], tip: `<b>${esc(wdShort(date))} ${esc(dayMonth(date))}</b><br><span class="muted">Bez dat</span>` };
        const segments = hasStages(n)
          ? STAGES.map((s) => ({ cls: s.cls, value: n[s.key] || 0 }))
          : [{ fill: "var(--series)", value: n.total_min }];
        return {
          label, dim: false,
          total: segments.reduce((a, s) => a + s.value, 0),
          segments,
          tip: `<b>${esc(wdShort(date))} ${esc(dayMonth(date))} · ${esc(fmtDur(n.total_min))}</b><br>
            <span class="muted">${fmtTime(n.start_at)} → ${fmtTime(n.end_at)}</span>
            ${hasStages(n) ? STAGES.map((s) => tipRow(s.cls, s.name, fmtShort(n[s.key]))).join("") : ""}`,
        };
      }),
    });
  }
}

// ---------- c) Absence ----------
function viewAbsence() {
  const a = state.data.absence;
  if (!a) {
    $main.innerHTML = `${largeTitle("Absence")}${errorNotice()}
      <div class="empty">Absence zatím nebyla stažena.<br>Stáhni ji v Nastavení → „Stáhnout absenci teď“.</div>`;
    return;
  }
  const T = a.totals;
  const subjects = a.subjects || [];

  $main.innerHTML = `${largeTitle("Absence")}
    ${errorNotice()}
    <div class="card">
      <h2>Za pololetí</h2>
      <div class="hero">${fmtNum(T.hours)}<span class="unit">h</span></div>
      <div class="sub">omluveno ${fmtHours(T.excused)} · neomluveno ${fmtHours(T.unexcused)}${T.unsolved ? ` · neřešeno ${fmtHours(T.unsolved)}` : ""}</div>
    </div>
    <div class="stats">
      <div class="stat"><div class="k">Dny s absencí</div><div class="v">${T.days}</div></div>
      <div class="stat"><div class="k">Pozdní příchody</div><div class="v">${T.late}<small>×</small></div></div>
      <div class="stat"><div class="k">Dřívější odchody</div><div class="v">${T.soon}<small>×</small></div></div>
      <div class="stat"><div class="k">Školní akce</div><div class="v">${fmtNum(T.school)}<small> h</small></div></div>
    </div>

    <div class="section-header">Po předmětech</div>
    ${subjects.length ? `<div class="list">${subjects.map((s) => `
      <div class="row"><span class="title">${esc(s.name)} ${s.over_threshold ? `<span class="badge critical">⚠︎ nad limitem</span>` : ""}
        <span class="note">${fmtNum(s.absent)} z ${s.lessons} h${s.late ? ` · pozdě ${s.late}×` : ""}</span>
        <div class="pbar" aria-hidden="true"><i class="${s.over_threshold ? "over" : ""}" style="width:${Math.min(100, s.percent * 100)}%"></i><b style="left:${Math.min(100, a.threshold * 100)}%"></b></div>
        </span><span class="value">${fmtPct(s.percent)}</span></div>`).join("")}</div>
      <p class="section-footer">Svislá čárka = limit ${fmtPct(a.threshold)}.</p>`
      : `<div class="card muted" style="font-size:15px">Škola nezveřejňuje procenta absence po předmětech.</div>`}
    <p class="section-footer">Staženo ${esc(fmtDateTime(a.fetched_at))}</p>`;
}

// ---------- d) Tep ----------
function agoText(iso) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "právě teď";
  if (m < 60) return `před ${m} min`;
  if (m < 1440) return `před ${Math.floor(m / 60)} h ${m % 60} min`;
  const d = Math.floor(m / 1440);
  return `před ${d} ${d === 1 ? "dnem" : "dny"}`;
}

function placeTip(html, clientX, svg) {
  $tooltip.innerHTML = html;
  $tooltip.hidden = false;
  const tw = $tooltip.offsetWidth, th = $tooltip.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - tw - 8, clientX - tw / 2));
  $tooltip.style.left = `${left}px`;
  $tooltip.style.top = `${Math.max(8, svg.getBoundingClientRect().top - th - 6)}px`;
}

const GAP_MS = 30 * 60000;

/** Čárový graf: průměr (čára) + rozsah min–max (světlé pásmo), přerušení při mezeře > 30 min. */
function drawLineChart(el, { points, start, end, height = 200, ariaLabel, scale, ticks, tip }) {
  const W = Math.max(260, Math.floor(el.clientWidth));
  const padL = 32, padR = 6, padT = 12, padB = 22;
  const iw = W - padL - padR, ih = height - padT - padB;
  const lo = scale ? scale.lo : Math.max(30, Math.floor((Math.min(...points.map((p) => p.min)) - 5) / 10) * 10);
  const hi = scale ? scale.hi : Math.ceil((Math.max(...points.map((p) => p.max)) + 5) / 10) * 10;
  const step = scale ? scale.step : hi - lo > 80 ? 40 : 20;
  const x = (t) => padL + ((t - start) / (end - start)) * iw;
  const y = (v) => padT + ih - ((v - lo) / (hi - lo)) * ih;

  // souvislé úseky
  const segs = [];
  points.forEach((p, i) => {
    if (i === 0 || p.t - points[i - 1].t > GAP_MS) segs.push([]);
    segs[segs.length - 1].push(p);
  });

  let s = `<svg class="chart" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="${esc(ariaLabel)}">`;
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
    s += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/>`;
    s += `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${fmtNum(v)}</text>`;
  }
  if (ticks) s += ticks.map((k) => `<text x="${x(k.t)}" y="${height - 6}" text-anchor="${k.anchor}">${k.label}</text>`).join("");
  else for (let h = 0; h <= 24; h += 6) {
    const t = start + h * 3600e3;
    const anchor = h === 0 ? "start" : h === 24 ? "end" : "middle";
    s += `<text x="${x(t)}" y="${height - 6}" text-anchor="${anchor}">${h === 24 ? "teď" : fmtTime(new Date(t).toISOString())}</text>`;
  }
  for (const seg of segs) {
    if (seg.length > 1) {
      const top = seg.map((p) => `${x(p.t)},${y(p.max)}`).join(" L");
      const bot = [...seg].reverse().map((p) => `${x(p.t)},${y(p.min)}`).join(" L");
      s += `<path d="M${top} L${bot} Z" style="fill:var(--series);opacity:.16"/>`;
      s += `<path d="M${seg.map((p) => `${x(p.t)},${y(p.avg)}`).join(" L")}" fill="none" style="stroke:var(--series)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    } else {
      const p = seg[0];
      if (p.max > p.min) s += `<line x1="${x(p.t)}" x2="${x(p.t)}" y1="${y(p.max)}" y2="${y(p.min)}" style="stroke:var(--series);opacity:.35" stroke-width="6" stroke-linecap="round"/>`;
      s += `<circle cx="${x(p.t)}" cy="${y(p.avg)}" r="4" style="fill:var(--series)"/>`;
    }
  }
  s += `<line id="cross" class="avg" x1="0" x2="0" y1="${padT}" y2="${padT + ih}" visibility="hidden"/>`;
  s += `<circle id="crossdot" r="5" style="fill:var(--series);stroke:var(--card)" stroke-width="2" visibility="hidden"/>`;
  s += `<rect class="hit" x="${padL}" y="0" width="${iw}" height="${height}"/></svg>`;
  el.innerHTML = s;

  const svg = el.querySelector("svg");
  const cross = svg.querySelector("#cross"), dot = svg.querySelector("#crossdot");
  const show = (ev) => {
    const r = svg.getBoundingClientRect();
    const t = start + ((ev.clientX - r.left - padL) / iw) * (end - start);
    let best = points[0];
    for (const p of points) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    const px = x(best.t);
    cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", px); dot.setAttribute("cy", y(best.avg)); dot.setAttribute("visibility", "visible");
    const iso = new Date(best.t).toISOString();
    placeTip(tip ? tip(best) : `<b>${fmtTime(iso)} · ${Math.round(best.avg)} tepů/min</b>` +
      (best.max > best.min ? `<br><span class="muted">rozsah ${best.min}–${best.max}</span>` : ""), r.left + px, svg);
  };
  const hide = () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); $tooltip.hidden = true; };
  svg.addEventListener("pointermove", show);
  svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
  charts.set(el, hide);
}

/** Denní rozsah: svislý pruh min–max + tečka průměru. */
function drawRangeChart(el, { items, height = 170, ariaLabel }) {
  const W = Math.max(260, Math.floor(el.clientWidth));
  const padL = 32, padR = 4, padT = 12, padB = 22;
  const iw = W - padL - padR, ih = height - padT - padB;
  const withData = items.filter((i) => i.n);
  const lo = Math.max(30, Math.floor((Math.min(...withData.map((i) => i.min)) - 5) / 10) * 10);
  const hi = Math.ceil((Math.max(...withData.map((i) => i.max)) + 5) / 10) * 10;
  const step = hi - lo > 80 ? 40 : 20;
  const y = (v) => padT + ih - ((v - lo) / (hi - lo)) * ih;
  const slot = iw / items.length;

  let s = `<svg class="chart" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="${esc(ariaLabel)}">`;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    s += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/>`;
    s += `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  s += `<rect class="hl" id="hl" x="0" y="${padT - 6}" width="${slot}" height="${ih + 6}" rx="6" visibility="hidden"/>`;
  items.forEach((it, i) => {
    const cx = padL + slot * i + slot / 2;
    if (it.n) {
      const top = y(it.max), bot = y(it.min);
      s += `<rect x="${cx - 5}" y="${top}" width="10" height="${Math.max(4, bot - top)}" rx="5" style="fill:var(--series);opacity:.35"/>`;
      s += `<circle cx="${cx}" cy="${y(it.avg)}" r="5" style="fill:var(--series);stroke:var(--card)" stroke-width="2"/>`;
    }
    s += `<text x="${cx}" y="${height - 6}" text-anchor="middle"${it.dim ? ' opacity="0.55"' : ""}>${esc(it.label)}</text>`;
  });
  items.forEach((_, i) => { s += `<rect class="hit" data-i="${i}" x="${padL + slot * i}" y="0" width="${slot}" height="${height}"/>`; });
  s += "</svg>";
  el.innerHTML = s;

  const svg = el.querySelector("svg"), hl = svg.querySelector("#hl");
  const show = (ev) => {
    const t = ev.target.closest?.(".hit");
    if (!t) return;
    const i = Number(t.dataset.i);
    hl.setAttribute("x", padL + slot * i); hl.setAttribute("visibility", "visible");
    const r = t.getBoundingClientRect();
    placeTip(items[i].tip, r.left + r.width / 2, svg);
  };
  const hide = () => { hl.setAttribute("visibility", "hidden"); $tooltip.hidden = true; };
  svg.addEventListener("pointermove", show);
  svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
  charts.set(el, hide);
}

function viewHeart() {
  const h = state.data.heart || {};
  const today = todayPrague();
  const latest = h.latest;
  const T = (h.days || []).find((d) => d.date === today);
  const day = (h.day || []).map((p) => ({ t: new Date(p.time).getTime() + 150000, avg: p.avg, min: p.min, max: p.max, n: p.n }));
  const day24 = day.length ? {
    min: Math.min(...day.map((p) => p.min)), max: Math.max(...day.map((p) => p.max)),
    avg: Math.round(day.reduce((a, p) => a + p.avg * p.n, 0) / day.reduce((a, p) => a + p.n, 0)),
    n: day.reduce((a, p) => a + p.n, 0),
  } : null;
  const stale = latest && Date.now() - new Date(latest.time).getTime() > 3 * 3600e3;
  const stat = (k, v) => `<div class="stat"><div class="k">${k}</div><div class="v">${v ?? "–"}</div></div>`;

  if (!latest) {
    $main.innerHTML = `${largeTitle("Tep")}${errorNotice()}
      <div class="card"><h2>Zatím žádná data</h2>
        <p class="muted" style="margin:0;font-size:15px">Otevři na telefonu aplikaci <b>Spánek sync</b>. Při otevření odešle tep
        z posledních 7 dní a potom každých 30 minut nové hodnoty.</p></div>`;
    return;
  }

  const byDate = new Map((h.days || []).map((d) => [d.date, d]));
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));

  $main.innerHTML = `${largeTitle("Tep", `<small>${esc(fmtDateLong(today))}</small>`)}
    ${errorNotice()}
    <div class="card">
      <h2>Poslední měření</h2>
      <div class="hero">${latest.bpm}<span class="unit">tepů/min</span></div>
      <div class="sub">${esc(agoText(latest.time))} · ${fmtTime(latest.time)}
        ${stale ? ` · <span class="badge neutral">starší data</span>` : ""}</div>
    </div>
    <div class="stats three">
      ${stat("Dnes min", T?.min)}${stat("Dnes Ø", T ? Math.round(T.avg) : null)}${stat("Dnes max", T?.max)}
    </div>

    <div class="section-header">Posledních 24 hodin</div>
    <div class="card">
      ${day24 ? `<div class="sub" style="margin:0 0 8px">min ${day24.min} · Ø ${day24.avg} · max ${day24.max} · ${day24.n} měření</div>
      <div id="hr-day"></div>
      <div class="legend" style="margin-top:8px;grid-template-columns:1fr">
        <div class="item"><span class="dot" style="background:var(--series)"></span>Průměr za 5 minut</div>
        <div class="item"><span class="dot" style="background:var(--series);opacity:.3"></span>Rozsah min–max</div>
      </div>` : `<div class="muted" style="font-size:15px">Za posledních 24 hodin žádná měření.</div>`}
    </div>

    <div class="section-header">Posledních 7 dní</div>
    <div class="card">
      <div id="hr-week"></div>
      <details class="table-view"><summary>Zobrazit tabulku</summary>
        <table><thead><tr><th>Den</th><th>Min</th><th>Ø</th><th>Max</th><th>Měření</th></tr></thead><tbody>
        ${[...week].reverse().map((d) => { const x = byDate.get(d); return `<tr><td>${esc(wdShort(d))} ${esc(dayMonth(d))}</td><td>${x?.min ?? "–"}</td><td>${x ? Math.round(x.avg) : "–"}</td><td>${x?.max ?? "–"}</td><td>${x?.n ?? 0}</td></tr>`; }).join("")}
        </tbody></table></details>
    </div>

    <div class="section-header">Poslední hodnoty</div>
    <div class="list">
      ${(h.recent || []).slice(0, 10).map((r) => `<div class="row"><span class="title">${esc(fmtDateTime(r.time))}</span><span class="value"><b style="color:var(--label)">${r.bpm}</b> tepů/min</span></div>`).join("")}
    </div>
    <p class="section-footer">Z telefonu naposledy přijato ${h.last_upload_at ? esc(fmtDateTime(h.last_upload_at)) : "–"}. Data se obnovují automaticky.</p>`;

  const elDay = document.getElementById("hr-day");
  if (elDay) {
    const end = Date.now();
    drawLineChart(elDay, { points: day, start: end - 24 * 3600e3, end, ariaLabel: "Tep za posledních 24 hodin" });
  }
  const elWeek = document.getElementById("hr-week");
  if (elWeek && week.some((d) => byDate.get(d))) {
    drawRangeChart(elWeek, {
      ariaLabel: "Tep za posledních 7 dní",
      items: week.map((d) => {
        const x = byDate.get(d);
        return {
          label: wdShort(d), dim: false, n: x?.n || 0, min: x?.min, max: x?.max, avg: x?.avg,
          tip: `<b>${esc(wdShort(d))} ${esc(dayMonth(d))}</b><br>` + (x
            ? tipRow("", "Min", String(x.min)) + tipRow("", "Průměr", String(Math.round(x.avg))) + tipRow("", "Max", String(x.max)) + tipRow("", "Měření", String(x.n))
            : `<span class="muted">Bez dat</span>`),
        };
      }),
    });
  }
}

// ---------- Nastavení ----------
async function viewSettings() {
  const d = state.data;
  const s = d.settings || {};
  const standalone = isStandalone();

  const sw = (key, title, note, checked) => `
    <label class="row"><span class="title">${title}${note ? `<span class="note">${note}</span>` : ""}</span>
      <span class="switch"><input type="checkbox" data-setting="${key}" ${checked ? "checked" : ""}><span></span></span></label>`;

  $main.innerHTML = `${largeTitle("Nastavení")}
    ${errorNotice()}
    <div class="section-header">Data</div>
    <div class="list">
      <div class="row"><button class="link" data-action="refresh">Obnovit</button><span class="value">${d.loaded_at ? esc(fmtDateTime(d.loaded_at)) : ""}</span></div>
      <div class="row"><button class="link" id="fetch-absence">Stáhnout absenci teď</button></div>
    </div>
    ${MODE === "full" ? `<p class="section-footer">Stáhne absenci z Bakalářů a pošle notifikaci se souhrnem.</p>

    <div class="section-header">Upozornění</div>
    <div class="list">
      ${sw("sleep_notify", "Spánek po nahrání", "Notifikace hned, jak dorazí nová noc", s.sleep_notify)}
      ${sw("sleep_missing_alert", "Spánek nedorazil", "V 10:00, když chybí data o noci", s.sleep_missing_alert)}
      ${sw("absence_weekdays_only", "Absence jen po–pá", "O víkendu se v 15:55 nic nestahuje", s.absence_weekdays_only)}
      ${sw("absence_quiet_mode", "Shrnutí i bez novinek", "Když není škola nebo nic nového, pošle krátké shrnutí (jinak nic)", s.absence_quiet_mode === "summary")}
    </div>` : `<p class="section-footer">Tep posílají hodinky každou minutu, spánek aplikace Spánek sync z telefonu ráno (5–11 h), absence se stahuje z Bakalářů v 15:55 (po–pá) nebo tlačítkem výše.</p>`}

    <div class="section-header">Přístup</div>
    <div class="list">
      <div class="row"><button class="link danger" id="logout">Odhlásit z tohoto zařízení</button></div>
    </div>
    <p class="section-footer">Režim: ${standalone ? "aplikace na ploše" : "prohlížeč"}. Přístup: schválené zařízení. Odebrat ho jde i z aplikace Spánek sync.</p>`;

  const on = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);
  // Notification.requestPermission musí být vyvoláno přímo kliknutím
  on("enable-push", () => enableNotifications());
  on("disable-push", () => disableNotifications());
  on("logout", () => { if (confirm("Odhlásit toto zařízení? Pro nový přístup bude potřeba schválení v telefonu.")) logout(); });
  on("test-push", async (e) => {
    e.target.disabled = true;
    try {
      const r = await api("admin", { method: "POST", body: { action: "test-push" } });
      toast(r.sent ? `Odesláno na ${r.sent} ${r.sent === 1 ? "zařízení" : "zařízení"}.` : "Odeslání selhalo.");
    } catch (err) { toast(err.message); }
    e.target.disabled = false;
  });
  on("fetch-absence", async (e) => {
    e.target.disabled = true; e.target.textContent = "Stahuji z Bakalářů…";
    try {
      const r = await api("fetch-absence", { method: "POST", body: { notify: MODE === "full" } });
      toast(`Staženo. Celkem za pololetí ${fmtHours(r.summary?.totals?.hours)}.`);
      await load({ quiet: true });
    } catch (err) {
      toast(`Chyba: ${err.message}`, 6000);
      e.target.disabled = false; e.target.textContent = "Stáhnout absenci teď";
    }
  });
  $main.querySelectorAll("[data-action=refresh]").forEach((b) => b.addEventListener("click", () => load()));
  $main.querySelectorAll("[data-setting]").forEach((inp) => inp.addEventListener("change", async () => {
    const key = inp.dataset.setting;
    const value = key === "absence_quiet_mode" ? (inp.checked ? "summary" : "silent") : inp.checked;
    try {
      const r = await api("admin", { method: "POST", body: { action: "save-settings", settings: { [key]: value } } });
      state.data.settings = r.settings;
      localStorage.setItem(LS_CACHE, JSON.stringify(state.data));
    } catch (err) {
      inp.checked = !inp.checked;
      toast(err.message);
    }
  }));
}

// ------------------------------------------------------------
//  Start
// ------------------------------------------------------------
if ("serviceWorker" in navigator) {
  // Nová verze service workeru převzala stránku → jednou obnov, ať běží nový kód
  if (navigator.serviceWorker.controller) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloaded) return;
      reloaded = true;
      location.reload();
    });
  }
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
    .then((reg) => {
      // při návratu do aplikace zkontroluj aktualizaci
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    })
    .catch((e) => console.warn("SW registrace selhala", e));
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.type === "refresh") load({ quiet: true });
    if (e.data?.type === "navigate" && e.data.url) location.hash = new URL(e.data.url, location.href).hash;
  });
}

window.addEventListener("hashchange", () => { window.scrollTo(0, 0); render(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") load({ quiet: true });
});
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (["spanek", "absence", "tep"].includes(route())) render(); }, 150);
});

render();
load({ quiet: true });

// Na obrazovce Tep obnovuj data každou minutu, dokud je aplikace vidět
setInterval(() => {
  if (document.visibilityState === "visible" && state.token && route() === "tep") load({ quiet: true });
}, 60_000);
