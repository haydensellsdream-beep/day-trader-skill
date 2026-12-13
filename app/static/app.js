"use strict";
// The Day Trader app: every button calls one of the trader-* tools through app/server.py.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n2 = (v) => (v == null || v === "" ? "–" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const usd = (v) => (v == null ? "–" : "$" + n2(v));
const pct = (v, d = 1) => (v == null ? "–" : (Number(v) * 100).toFixed(d) + "%");
const signed = (v) => (v == null ? "–" : (v > 0 ? "+" : "") + Number(v).toFixed(1) + "%");
const big = (v) => {
  if (v == null) return "–";
  const a = Math.abs(v);
  if (a >= 1e12) return "$" + (v / 1e12).toFixed(2) + "T";
  if (a >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
  return "$" + n2(v);
};
const nyTime = (iso) => {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
  } catch { return iso; }
};

let S = {};          // server state
let scanMode = "orb";

async function api(path, body) {
  const res = await fetch("/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
  });
  let data;
  try { data = await res.json(); } catch { data = { ok: false, error: "The app server did not answer. Is it still running?" }; }
  return data;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add("hidden"), 2600);
}

function errBox(r) {
  const msg = r.error || r.stderr || "Something went wrong.";
  return `<div class="err">${esc(msg)}</div>` + cmd(r);
}
const cmd = (r) => (r && r.command ? `<details class="cmd"><summary>Command</summary><code>${esc(r.command)}</code></details>` : "");
const notes = (arr, cls = "") => (arr && arr.length ? `<ul class="notes">${arr.map((x) => `<li class="${cls}">${esc(x)}</li>`).join("")}</ul>` : "");
const stat = (k, v, c = "") => `<div class="stat"><div class="k">${esc(k)}</div><div class="v ${c}">${v}</div></div>`;

async function busy(btn, outEl, fn) {
  const label = btn.textContent;
  btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>${esc(label)}`;
  if (outEl) outEl.innerHTML = `<p class="muted"><span class="spinner"></span>Working…</p>`;
  try { return await fn(); }
  catch (e) { if (outEl) outEl.innerHTML = `<div class="err">${esc(e.message || e)}</div>`; }
  finally { btn.disabled = false; btn.textContent = label; }
}

// ---------------------------------------------------------------- navigation
function show(view) {
  $$("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === view));
  $$(".view").forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + view));
  if (view === "alerts") loadAlerts();
  if (view === "settings") renderSettings();
  history.replaceState(null, "", "#" + view);
}
$$("#nav a").forEach((a) => a.addEventListener("click", () => show(a.dataset.view)));

// ---------------------------------------------------------------- state / clock
async function loadState() {
  S = await api("state");
  const c = S.clock || {};
  const open = c.open;
  $("#clock").innerHTML = `<span class="dot" style="background:${open ? "var(--green)" : "var(--red)"}"></span>
    <b>NYSE ${open ? "open" : "closed"}</b><span class="muted">${esc(c.now_new_york || "")} New York · ${esc(c.reason || "")}${!open && c.next_open ? " · opens " + esc(c.next_open) : ""}</span>`;
  $("#demo").checked = !!S.demo;
  const paper = (S.config || {}).paper !== false;
  $("#paper").textContent = paper ? "PAPER" : "LIVE ACCOUNT";
  $("#paper").classList.toggle("live", !paper);
  $("#demo-note").textContent = S.demo
    ? "Replaying Monday Oct 19 2026, 10:15 AM, from saved real data. Your own files are untouched."
    : "Live: free delayed data from Yahoo, SEC and the House Clerk.";
  const b = $("#banner");
  if (S.demo) {
    b.innerHTML = `<b>Demo mode.</b> The clock is pinned at 10:15 AM New York on Monday October 19 2026, and data comes from saved real files. Try the trade planner with <b>TSLA</b>. Earnings: AAPL, KO. News: TSLA, AAPL, KO.`;
    b.classList.remove("hidden");
  } else b.classList.add("hidden");
}
$("#demo").addEventListener("change", async (e) => {
  await api("mode", { demo: e.target.checked });
  $$(".out").forEach((o) => (o.innerHTML = ""));
  $$(".tag").forEach((t) => { t.textContent = ""; t.className = "tag"; });
  $$(".step").forEach((s) => s.classList.remove("done"));
  ["#scan-out", "#n-out", "#a-out", "#pl-out", "#al-rings"].forEach((s) => ($(s).innerHTML = ""));
  if (e.target.checked && !$("#p-symbol").value) $("#p-symbol").value = "TSLA";
  await loadState();
  toast(e.target.checked ? "Demo mode on" : "Live data on");
});
setInterval(() => { if (!S.demo) loadState(); }, 60000);

// ---------------------------------------------------------------- scanner
$$("#scan-mode button").forEach((b) => b.addEventListener("click", () => {
  scanMode = b.dataset.v;
  $$("#scan-mode button").forEach((x) => x.classList.toggle("on", x === b));
  $$(".orb-only").forEach((x) => x.classList.toggle("hidden", scanMode !== "orb"));
}));
$("#scan-run").addEventListener("click", (e) => busy(e.currentTarget, $("#scan-out"), async () => {
  const r = await api("scan", { mode: scanMode, symbols: $("#scan-symbols").value, limit: $("#scan-limit").value, at: $("#scan-at").value });
  $("#scan-out").innerHTML = r.ok ? renderScan(r.data) + cmd(r) : errBox(r);
  $$("#scan-out [data-plan]").forEach((b) => b.addEventListener("click", () => planFor(b.dataset.plan)));
  $$("#scan-out [data-news]").forEach((b) => b.addEventListener("click", () => { $("#n-tickers").value = b.dataset.news; show("news"); $("#n-run").click(); }));
}));

function renderScan(d) {
  if (!d) return `<p class="muted">No result.</p>`;
  const orb = d.mode === "orb";
  const hits = d.hits || [];
  const head = `<div class="stats">${stat("As of", esc(d.as_of))}${stat("Scanned", d.scanned)}${stat("Hits", hits.length, hits.length ? "g" : "")}${stat("Failed", d.failed ?? 0)}</div>`;
  if (!hits.length) return `<div class="card">${head}<p class="muted">Nothing matched yet. ${esc(d.note || "")}</p></div>`;
  const rows = hits.map((h) => orb
    ? `<tr><td><b>${esc(h.symbol)}</b></td><td>${esc((h.setups || []).join(", "))}</td><td class="num">${n2(h.price)}</td><td>${esc(h.at)}</td><td class="num">${n2(h.or_low)} – ${n2(h.or_high)}</td><td class="num up">+${n2(h.pct_over)}%</td>
       <td><button class="link" data-plan="${esc(h.symbol)}">Plan trade →</button><button class="link" data-news="${esc(h.symbol)}">News</button></td></tr>`
    : `<tr><td><b>${esc(h.symbol)}</b></td><td>${esc((h.setups || []).map((s) => s.replace(/_/g, " ")).join(", "))}</td><td class="num">${n2(h.price)}</td><td>${esc(h.close_date)}</td><td class="num">${h.rsi ?? "–"}</td><td class="num">${(h.volume || 0).toLocaleString()}</td>
       <td><button class="link" data-plan="${esc(h.symbol)}">Plan trade →</button><button class="link" data-news="${esc(h.symbol)}">News</button></td></tr>`).join("");
  const th = orb
    ? `<th>Ticker</th><th>Setup</th><th class="num">Price</th><th>Broke out</th><th class="num">Opening range</th><th class="num">Over the top</th><th></th>`
    : `<th>Ticker</th><th>Setup</th><th class="num">Close</th><th>Date</th><th class="num">RSI</th><th class="num">Volume</th><th></th>`;
  return `<div class="card">${head}<div class="tablewrap"><table><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="muted small">${esc(d.note || "")} Saved to trader/watchlist.json.</p></div>`;
}

function planFor(sym) {
  $("#p-symbol").value = sym;
  show("planner");
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- planner
$("#p-setup").addEventListener("change", (e) => $(".level-only").classList.toggle("hidden", e.target.value !== "level"));
$("#p-stop").addEventListener("change", (e) => {
  const v = e.target.value, x = ["atr", "pct", "price"].includes(v);
  $(".stop-x").classList.toggle("hidden", !x);
  $("#stop-x-label").textContent = { atr: "ATR ×", pct: "Percent", price: "Stop price" }[v] || "Value";
  if (v === "atr" && !$("#p-stop-x").value) $("#p-stop-x").value = "1.5";
  if (v === "pct" && !$("#p-stop-x").value) $("#p-stop-x").value = "1";
});
$("#p-target").addEventListener("change", (e) => $(".target-x").classList.toggle("hidden", e.target.value !== "price"));

function setTag(step, text, cls) {
  const t = $(`.tag[data-for="${step}"]`);
  t.textContent = text || ""; t.className = "tag " + (cls || "");
  t.closest(".step").classList.toggle("done", cls === "ok" || cls === "info");
}

const steps = {
  async entry() {
    const sym = $("#p-symbol").value.trim().toUpperCase();
    const r = await api("entry", { symbol: sym, setup: $("#p-setup").value, level: $("#p-level").value, or_minutes: $("#p-orm").value });
    if (!r.ok) { $("#o-entry").innerHTML = errBox(r); setTag("entry", "ERROR", "bad"); return false; }
    const d = r.data, st = d.status;
    const cls = st === "triggered" ? "ok" : st === "waiting" ? "info" : "warn";
    setTag("entry", st.toUpperCase(), cls);
    const orr = d.opening_range || {}, tr = d.trigger || {};
    $("#o-entry").innerHTML = `<div class="verdict">${esc(d.symbol)}: ${esc(st)}${d.reason ? " · " + esc(d.reason) : ""}</div>
      <div class="stats">
        ${stat("Range low", n2(orr.low))}${stat("Range high", n2(orr.high))}
        ${tr.price ? stat("Entry", n2(tr.price), "g") + stat("At", esc(tr.time)) + stat("Over the top", n2(tr.pct_over) + "%") : ""}
        ${d.last ? stat("Last close", n2(d.last.close)) : ""}
        ${d.forming ? stat("Forming bar", n2(d.forming.price)) : ""}
      </div>
      <p class="muted small">Entry window ${esc(d.no_entries_before)}–${esc(d.no_entries_after)} NY · data as of ${esc(d.data_time || "")}. ${st === "triggered" ? "Saved to trader/entry.json." : "Not triggered: you can still plan ahead by typing an entry price in step 2."}</p>${cmd(r)}`;
    return st === "triggered" ? true : "notyet";
  },
  async exit() {
    let stop = $("#p-stop").value;
    if (["atr", "pct", "price"].includes(stop)) stop += ":" + $("#p-stop-x").value;
    let target = $("#p-target").value;
    if (target === "price") target = "price:" + $("#p-target-x").value;
    const r = await api("exit", { stop, target, entry: $("#p-entry-px").value });
    if (!r.ok) { $("#o-exit").innerHTML = errBox(r); setTag("exit", "ERROR", "bad"); return false; }
    const p = r.data;
    setTag("exit", "PLAN SET", "ok");
    $("#o-exit").innerHTML = `<div class="stats">${stat("Entry", n2(p.entry))}${stat("Stop", n2(p.stop), "r")}${stat("Target", n2(p.target), "g")}
      ${stat("Risk / share", n2(p.risk_per_share))}${stat("Reward : risk", Number(p.reward_risk).toFixed(2))}${stat("Flat by", esc(p.flat_by))}</div>
      <p class="why">Stop: ${esc(p.stop_label)} (${esc(p.stop_detail)}). Target: ${esc(p.target_label)}.</p>
      ${notes(p.warnings, "w")}<p class="muted small">${esc(p.note)}</p>${cmd(r)}`;
    return true;
  },
  async tm() {
    const r = await api("timemachine", { replays: $("#p-replays").value, seed: $("#p-seed").value });
    if (!r.ok) { $("#o-tm").innerHTML = errBox(r); setTag("tm", "ERROR", "bad"); return false; }
    const d = r.data, mc = d.mc || {}, h = d.history || {};
    const good = mc.p_target > mc.p_stop + 0.1, badv = mc.p_stop > mc.p_target + 0.1;
    setTag("tm", good ? "ODDS LEAN YOUR WAY" : badv ? "ODDS AGAINST" : "COIN FLIP", good ? "ok" : badv ? "bad" : "warn");
    const w = (x) => Math.max(0, x * 100).toFixed(1);
    $("#o-tm").innerHTML = `<div class="verdict">${esc(d.verdict)}</div>
      <div class="bars"><div style="width:${w(mc.p_target)}%;background:var(--green)">${w(mc.p_target)}%</div><div style="width:${w(mc.p_neither)}%;background:#64748b">${w(mc.p_neither)}%</div><div style="width:${w(mc.p_stop)}%;background:var(--red)">${w(mc.p_stop)}%</div></div>
      <div class="legend"><span><i style="background:var(--green)"></i>target first</span><span><i style="background:#64748b"></i>neither by ${esc(mc.until || "the close")}</span><span><i style="background:var(--red)"></i>stop first</span></div>
      ${fanChart(d)}
      <div class="stats" style="margin-top:10px">${stat("Replays", (mc.replays || 0).toLocaleString())}${stat("Median close", n2(mc.median_close))}${stat("5–95% range", n2(mc.p5_close) + " – " + n2(mc.p95_close))}${stat("Avg R", (mc.avg_R ?? 0).toFixed(3), mc.avg_R > 0 ? "g" : "r")}</div>
      <h3 style="margin-top:14px">The same rule on the last ${h.sessions ?? "–"} real sessions</h3>
      <div class="stats">${stat("Fired", h.triggered ?? "–")}${stat("Hit target", h.target ?? "–", "g")}${stat("Hit stop", h.stop ?? "–", "r")}${stat("Neither", h.close ?? "–")}${stat("Avg R", h.avg_R != null ? h.avg_R.toFixed(3) : "–", h.avg_R > 0 ? "g" : "r")}</div>
      ${h.trades && h.trades.length ? `<details><summary class="muted">Every past trade (${h.trades.length})</summary><div class="tablewrap"><table><thead><tr><th>Date</th><th>Time</th><th class="num">Entry</th><th class="num">Stop</th><th class="num">Target</th><th>Outcome</th><th class="num">R</th></tr></thead><tbody>
        ${h.trades.map((t) => `<tr><td>${esc(t.date)}</td><td>${esc(t.time)}</td><td class="num">${n2(t.entry)}</td><td class="num">${n2(t.stop)}</td><td class="num">${n2(t.target)}</td><td class="${t.outcome === "target" ? "up" : t.outcome === "stop" ? "down" : ""}">${esc(t.outcome)}</td><td class="num">${Number(t.R).toFixed(2)}</td></tr>`).join("")}
      </tbody></table></div></details>` : ""}
      ${notes(d.verdict_notes)}${notes(d.warnings, "w")}<p class="muted small">${esc(d.note)}</p>${cmd(r)}`;
    return true;
  },
  async size() {
    const r = await api("budget", { budget: $("#p-budget").value, limit: $("#p-limit").checked });
    if (!r.ok) { $("#o-size").innerHTML = errBox(r); setTag("size", "ERROR", "bad"); return false; }
    const s = r.data.sizing || {};
    if (s.refusal || !s.qty) {
      setTag("size", "NO ORDER", "bad");
      $("#o-size").innerHTML = `<div class="err">${esc(s.refusal || "No shares fit your limits.")}</div>${cmd(r)}`;
      return false;
    }
    setTag("size", s.qty + " SHARES", "ok");
    $("#o-size").innerHTML = `<div class="stats">${stat("Shares", s.qty, "g")}${stat("Cost", usd(s.cost))}${stat("Max loss at stop", usd(s.max_loss), "r")}${stat("Order", esc(s.order_type))}${stat("Bound by", esc(s.bound_by))}</div>
      <table><thead><tr><th>Limit</th><th>How</th><th class="num">Shares</th></tr></thead><tbody>
      ${(s.limits || []).map((l) => `<tr><td>${l.binds ? "<b>" + esc(l.name) + "</b>" : esc(l.name)}</td><td class="muted">${esc(l.how)}</td><td class="num">${l.binds ? "<b>" + l.shares + "</b>" : l.shares}</td></tr>`).join("")}
      </tbody></table><p class="muted small">Order written to trader/orders.json.</p>${cmd(r)}`;
    return true;
  },
  async risk() {
    const r = await api("risk");
    if (!r.ok) { $("#o-risk").innerHTML = errBox(r); setTag("risk", "ERROR", "bad"); return false; }
    const d = r.data;
    const pass = d.block === 0 && d.pass > 0;
    setTag("risk", pass ? "PASS" : "BLOCK", pass ? "ok" : "bad");
    $("#o-risk").innerHTML = (d.results || []).map((x) => `<div class="ticket ${x.verdict === "PASS" ? "" : "block"}">
        <div class="big"><span class="tag ${x.verdict === "PASS" ? "ok" : "bad"}">${esc(x.verdict)}</span> ${esc(x.side)} ${esc(x.amount)} ${esc(x.symbol)} · max loss ${usd(x.max_loss)} · reward:risk ${x.reward_risk != null ? Number(x.reward_risk).toFixed(2) : "–"}</div>
        ${notes(x.reasons, "e")}${notes(x.warnings, "w")}${notes(x.info)}</div>`).join("")
      + `<p class="muted small">${d.paper ? "Paper account." : "Live account."} Cash after: ${usd(d.cash_after)}.</p>${notes(d.warnings, "w")}${cmd(r)}`;
    return pass;
  },
  async ticket() {
    const r = await api("ticket");
    if (!r.ok) { $("#o-ticket").innerHTML = errBox(r); setTag("ticket", "ERROR", "bad"); return false; }
    const ts = Array.isArray(r.data) ? r.data : [];
    if (!ts.length) { $("#o-ticket").innerHTML = `<p class="muted">No orders yet.</p>`; return false; }
    const ready = ts.some((t) => t.ready);
    setTag("ticket", ready ? "READY FOR YOUR YES" : "NOT READY", ready ? "ok" : "warn");
    $("#o-ticket").innerHTML = ts.map((t, i) => `<div class="ticket ${t.ready ? "" : "block"}">
        <div class="muted small">ORDER ${t.index} · ${t.paper ? "PAPER" : "LIVE"} account · ${esc(t.broker)}</div>
        <div class="big">${esc(t.plain.split(" / ")[0])}</div>
        ${t.plain.split(" / ").slice(1).map((x) => `<div>${esc(x)}</div>`).join("")}
        <p class="why">${esc(t.why || "")}</p><p><b>${esc(t.status)}</b></p>
        <details class="cmd"><summary>Exact order fields</summary><pre>${esc(JSON.stringify(t.tool_input, null, 2))}</pre></details>
        <button data-copy="${i}">Copy ticket</button></div>`).join("")
      + `<p class="muted">This app does not place orders. To place one, use <b>/trader-broker</b> in Claude (it asks for your yes, then Claude's own Allow once / Deny card), or enter it at your broker yourself.</p>${cmd(r)}`;
    $$("#o-ticket [data-copy]").forEach((b) => b.addEventListener("click", () => {
      const t = ts[+b.dataset.copy];
      navigator.clipboard.writeText(t.plain.replace(/ \/ /g, "\n") + "\n" + JSON.stringify(t.tool_input, null, 2)).then(() => toast("Ticket copied"));
    }));
    return true;
  },
};

const order = ["entry", "exit", "tm", "size", "risk", "ticket"];
const btnFor = { entry: "#p-entry", exit: "#p-exit", tm: "#p-tm", size: "#p-size", risk: "#p-risk", ticket: "#p-ticket" };
const outFor = { entry: "#o-entry", exit: "#o-exit", tm: "#o-tm", size: "#o-size", risk: "#o-risk", ticket: "#o-ticket" };
order.forEach((k) => $(btnFor[k]).addEventListener("click", (e) => busy(e.currentTarget, $(outFor[k]), steps[k])));

$("#p-all").addEventListener("click", (e) => busy(e.currentTarget, null, async () => {
  const note = $("#p-all-note");
  if (!$("#p-symbol").value.trim()) { note.textContent = "Enter a ticker first."; return; }
  order.forEach((k) => { $(outFor[k]).innerHTML = ""; setTag(k, ""); });
  for (const k of order) {
    note.innerHTML = `<span class="spinner"></span>${esc($(`#step-${k === "size" ? "size" : k} h2`).textContent)}…`;
    $(outFor[k]).innerHTML = `<p class="muted"><span class="spinner"></span>Working…</p>`;
    const ok = await steps[k]();
    if (k === "entry" && ok === "notyet" && $("#p-entry-px").value) continue;
    if (ok === "notyet") { note.textContent = "The entry has not triggered. Type a plan-ahead entry in step 2 to keep going."; return; }
    if (!ok && k !== "risk") { note.textContent = "Stopped at a step that needs a look."; return; }
    if (!ok && k === "risk") { note.textContent = "The risk check blocked this order."; }
  }
  if (!note.textContent.includes("blocked")) note.textContent = "Done. The ticket is at the bottom.";
}));

// ---------------------------------------------------------------- Time Machine chart
function fanChart(d) {
  const mc = d.mc || {}, bands = mc.bands || [], times = mc.band_times || [], p = d.plan || {};
  if (bands.length < 2) return "";
  const W = 820, H = 300, L = 54, R = 70, T = 14, B = 28;
  let lo = Math.min(...bands.map((b) => b[0]), p.stop ?? Infinity), hi = Math.max(...bands.map((b) => b[4]), p.target ?? -Infinity);
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const x = (i) => L + (i / (bands.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const area = (a, b) => bands.map((r, i) => `${x(i)},${y(r[a])}`).join(" ") + " " + bands.map((r, i) => `${x(i)},${y(r[b])}`).reverse().join(" ");
  const line = (k) => bands.map((r, i) => `${x(i)},${y(r[k])}`).join(" ");
  const hl = (v, color, label) => v == null ? "" : `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${color}" stroke-dasharray="5 4" stroke-width="1.5"/><text x="${W - R + 6}" y="${y(v) + 4}" style="fill:${color}">${label} ${n2(v)}</text>`;
  let grid = "";
  for (let k = 0; k <= 4; k++) { const v = lo + (k / 4) * (hi - lo); grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#1c2633"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(2)}</text>`; }
  times.forEach((t, i) => { if (t.endsWith(":00") || i === 0) grid += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(t)}</text>`; });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Fan chart of simulated prices">
    ${grid}
    <polygon points="${area(0, 4)}" fill="#3b82f622"/>
    <polygon points="${area(1, 3)}" fill="#3b82f644"/>
    <polyline points="${line(2)}" fill="none" stroke="#93c5fd" stroke-width="2"/>
    ${hl(p.target, "#10b981", "target")}${hl(p.stop, "#ef4444", "stop")}${hl(p.entry, "#94a3b8", "entry")}
  </svg><div class="legend" style="margin-top:6px"><span><i style="background:#3b82f644"></i>middle half of replays</span><span><i style="background:#3b82f622"></i>5th–95th percentile</span><span><i style="background:#93c5fd"></i>median path</span></div>`;
}

// ---------------------------------------------------------------- news
$("#n-run").addEventListener("click", (e) => busy(e.currentTarget, $("#n-out"), async () => {
  const r = await api("news", { tickers: $("#n-tickers").value, hours: $("#n-hours").value });
  if (!r.ok) { $("#n-out").innerHTML = errBox(r); return; }
  const d = r.data || {};
  const moves = (d.moves || []).map((m) => stat(m.ticker + (m.moving ? " · moving" : ""), `${n2(m.price)} <span class="${m.pct >= 0 ? "up" : "down"}" style="font-size:14px">${signed(m.pct)}</span>`)).join("");
  const items = (d.items || []).map((i) => `<div class="news-item"><div class="meta"><b>${esc(i.ticker)}</b><span>${esc(nyTime(i.time))}</span><span>${esc(i.source)}</span>
      ${i.kind !== "headline" ? `<span class="chip hot">${esc(i.kind)}</span>` : ""}${(i.tags || []).map((t) => `<span class="chip ${["earnings", "deal", "guidance", "fda", "halt"].includes(t) ? "hot" : ""}">${esc(t)}</span>`).join("")}</div>
      <a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a>${i.summary ? `<p>${esc(i.summary)}</p>` : ""}</div>`).join("");
  $("#n-out").innerHTML = `<div class="card">${moves ? `<div class="stats">${moves}</div>` : ""}${items || `<p class="muted">No news in that window.</p>`}${notes(d.notes)}${cmd(r)}</div>`;
}));

// ---------------------------------------------------------------- research
$("#a-run").addEventListener("click", (e) => busy(e.currentTarget, $("#a-out"), async () => {
  const r = await api("analyst", { ticker: $("#a-ticker").value });
  if (!r.ok) { $("#a-out").innerHTML = errBox(r); return; }
  $("#a-out").innerHTML = (r.data || []).map((c) => {
    const res = c.result || {}, f = c.filings || {};
    const rows = (res.rows || []).map((q) => `<tr><td>${esc(q.fiscal)}</td><td class="num">${big(q.revenue)}</td><td class="num ${q.revenue_yoy >= 0 ? "up" : "down"}">${signed(q.revenue_yoy)}</td><td class="num">${big(q.net_income)}</td><td class="num">${q.eps_diluted ?? "–"}</td><td class="num ${q.eps_yoy >= 0 ? "up" : "down"}">${signed(q.eps_yoy)}</td><td class="num">${q.gross_margin ?? "–"}%</td><td class="num">${q.net_margin ?? "–"}%</td></tr>`).join("");
    return `<div class="card"><h3>${esc(res.entity || c.ticker)} <span class="muted">${esc(c.ticker)}</span></h3>
      ${notes(c.changes)}
      <div class="tablewrap"><table><thead><tr><th>Quarter</th><th class="num">Revenue</th><th class="num">YoY</th><th class="num">Net income</th><th class="num">EPS</th><th class="num">YoY</th><th class="num">Gross m.</th><th class="num">Net m.</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${res.ttm ? `<p class="muted small">Last 12 months: revenue ${big(res.ttm.revenue)}, net income ${big(res.ttm.net_income)}, EPS ${res.ttm.eps_diluted}.</p>` : ""}
      <p class="small">${f.report ? `<a href="${esc(f.report.url)}" target="_blank" rel="noopener">${esc(f.report.form)} filed ${esc(f.report.filed)}</a>` : ""}
      ${f.earnings_8k ? ` · <a href="${esc(f.earnings_8k.exhibit || f.earnings_8k.url)}" target="_blank" rel="noopener">Earnings release (8-K ${esc(f.earnings_8k.filed)})</a>` : ""}</p>
      ${c.note ? `<p class="muted small">${esc(c.note)}</p>` : ""}</div>`;
  }).join("") + cmd(r);
}));

$("#pl-run").addEventListener("click", (e) => busy(e.currentTarget, $("#pl-out"), async () => {
  const r = await api("pelosi", { member: $("#pl-member").value });
  if (!r.ok) { $("#pl-out").innerHTML = errBox(r); return; }
  const rows = (r.data || []).map((x) => `<tr><td>${esc(x.filed)}</td><td>${esc(x.name)}</td><td>${esc(x.district)}</td><td><a href="${esc(x.url)}" target="_blank" rel="noopener">PTR ${esc(x.doc_id)} (PDF)</a></td></tr>`).join("");
  $("#pl-out").innerHTML = `<div class="card">${rows ? `<div class="tablewrap"><table><thead><tr><th>Filed</th><th>Member</th><th>District</th><th>Report</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted">No filings found.</p>`}
    <p class="muted small">Members must disclose trades over $1,000 within 45 days. To read the trades inside a PDF, use /trader-pelosi in Claude.</p>${cmd(r)}</div>`;
}));

// ---------------------------------------------------------------- alerts
async function loadAlerts() {
  const r = await api("alerts/list");
  const rules = (r.data || {}).rules || [];
  const st = (r.data || {}).state || {};
  const rang = st.rung || {};
  $("#al-list").innerHTML = rules.length ? `<table><thead><tr><th>Alert</th><th>Ticker</th><th class="num">Level</th><th>Note</th><th></th></tr></thead><tbody>
    ${rules.map((x) => { const hit = rang && rang[x.id]; return `<tr><td>${esc(x.type)}${x.date ? ` <span class="muted small">${esc(x.date)}</span>` : ""}</td><td>${esc(x.symbol || "")}</td><td class="num">${x.price != null ? n2(x.price) : esc(x.at || x.pct || "")}</td><td class="muted">${esc(x.note || x.label || "")}</td>
      <td>${hit ? `<span class="tag warn">RANG</span> <button class="link" data-reset="${esc(x.id)}">re-arm</button>` : ""}</td></tr>`; }).join("")}</tbody></table>`
    : `<p class="muted">No alerts yet. Add your plan's stop, target and the flat-by-close time with “From my trade plan”.</p>`;
  $$("#al-list [data-reset]").forEach((b) => b.addEventListener("click", async () => { await api("alerts/reset", { id: b.dataset.reset }); loadAlerts(); }));
}
async function addAlert(body) {
  const r = await api("alerts/add", body);
  const added = ((r.text || "").match(/^Added [^:]+/gm) || []).length;
  toast(r.ok ? (added > 1 ? added + " alerts added" : "Alert added") : (r.error || r.stderr));
  loadAlerts();
}
$("#al-plan").addEventListener("click", () => addAlert({ kind: "from_plan" }));
$("#al-bell").addEventListener("click", () => addAlert({ kind: "opening_bell" }));
$("#al-kind").addEventListener("change", (e) => $(".al-sym").classList.toggle("hidden", e.target.value === "at"));
$("#al-add").addEventListener("click", () => addAlert({ kind: $("#al-kind").value, symbol: $("#al-symbol").value, value: $("#al-value").value }));

async function checkAlerts() {
  const r = await api("alerts/check");
  if (!r.ok) { $("#al-rings").innerHTML = errBox(r); return; }
  const d = r.data || {};
  const rings = d.rings || [];
  $("#al-rings").innerHTML = rings.length
    ? rings.map((x) => `<div class="ticket block"><b>🔔 ${esc(x.message)}</b></div>`).join("") + `<p class="muted small">An alert is information, not an order.</p>`
    : `<p class="muted">Nothing hit. ${Object.entries(d.quotes || {}).map(([s, p]) => `${esc(s)} ${n2(p)}`).join(" · ")}</p>`;
  if (rings.length && "Notification" in window) {
    if (Notification.permission === "granted") rings.forEach((x) => new Notification("Day Trader alert", { body: x.message }));
    else if (Notification.permission !== "denied") Notification.requestPermission();
  }
  loadAlerts();
}
$("#al-check").addEventListener("click", (e) => busy(e.currentTarget, null, checkAlerts));
let alertTimer = null;
$("#al-auto").addEventListener("change", (e) => {
  clearInterval(alertTimer);
  if (e.target.checked) { checkAlerts(); alertTimer = setInterval(checkAlerts, 60000); }
});

$("#q-run").addEventListener("click", (e) => busy(e.currentTarget, $("#q-out"), async () => {
  const r = await api("quotes", { symbols: $("#q-symbols").value });
  if (!r.ok) { $("#q-out").innerHTML = errBox(r); return; }
  const q = Object.values((r.data || {}).quotes || {});
  $("#q-out").innerHTML = q.length ? `<table><thead><tr><th>Ticker</th><th class="num">Price</th><th class="num">Change</th><th class="num">Low – High</th><th>As of</th></tr></thead><tbody>
    ${q.map((x) => { const ch = x.prev_close ? (x.price / x.prev_close - 1) * 100 : null; return `<tr><td><b>${esc(x.symbol)}</b></td><td class="num">${n2(x.price)}</td><td class="num ${ch >= 0 ? "up" : "down"}">${signed(ch)}</td><td class="num">${n2(x.low)} – ${n2(x.high)}</td><td class="muted">${esc(nyTime(x.time))}</td></tr>`; }).join("")}
    </tbody></table>${notes((r.data || {}).errors, "e")}` : `<p class="muted">Add a ticker above, or make a trade plan first.</p>`;
}));

// ---------------------------------------------------------------- settings
const CFG = [
  ["Money", null],
  ["budget", "Account budget ($)", "number"], ["max_loss_per_trade_usd", "Max loss per trade ($)", "number"],
  ["max_daily_loss_usd", "Max loss per day ($)", "number"], ["cash_buffer_pct", "Cash kept aside (%)", "number"],
  ["max_position_pct", "Max one position (% of budget)", "number"], ["max_order_usd", "Max order size ($)", "number"],
  ["min_order_usd", "Min order size ($)", "number"],
  ["Rules", null],
  ["max_trades_per_day", "Max trades per day", "number"], ["max_orders_per_day", "Max orders per day", "number"],
  ["min_reward_risk", "Min reward : risk", "number"], ["no_entries_before", "No entries before (NY)", "text"],
  ["no_entries_after", "No entries after (NY)", "text"], ["flat_by", "Flat by (NY)", "text"],
  ["require_stop", "Every entry needs a stop", "bool"], ["fractional", "Fractional shares", "bool"],
  ["pdt_guard", "Count day trades (old PDT rule)", "bool"], ["paper", "Paper account", "bool"],
  ["Data", null],
  ["blocked", "Never trade these tickers", "list"], ["sec_user_agent", "SEC identity: your name and email (for news and earnings)", "text"],
];
function renderSettings() {
  const c = S.config || {};
  $("#cfg").innerHTML = CFG.map(([k, label, t]) => {
    if (!label) return `<h3>${esc(k)}</h3>`;
    const v = c[k];
    if (t === "bool") return `<label class="check"><input type="checkbox" name="${k}" ${v ? "checked" : ""}> ${esc(label)}</label>`;
    const val = t === "list" ? (v || []).join(", ") : v ?? "";
    return `<label class="${t === "list" || k === "sec_user_agent" ? "full" : ""}">${esc(label)}<input name="${k}" type="${t === "number" ? "number" : "text"}" step="any" value="${esc(val)}"></label>`;
  }).join("") + `<div class="full row"><button class="primary" type="submit">Save</button><span class="muted small">Saved to trader/config.json, the same file the skills read.</span></div>`;
  $("#cfg-where").textContent = "Workspace: " + (S.workspace || "") + (S.demo ? " (demo copy; turn demo mode off to edit your real settings)" : "");
}
$("#cfg").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {};
  CFG.forEach(([k, label, t]) => {
    if (!label) return;
    const el = $(`#cfg [name="${k}"]`);
    body[k] = t === "bool" ? el.checked : t === "list" ? el.value.split(/[\s,]+/).filter(Boolean) : el.value;
  });
  const r = await api("config", body);
  if (r.ok) { toast("Settings saved"); await loadState(); renderSettings(); } else toast(r.error || "Could not save");
});

// ---------------------------------------------------------------- boot
(async () => {
  await loadState();
  if (S.demo) $("#p-symbol").value = "TSLA";
  const v = location.hash.slice(1);
  if (v && $("#view-" + v)) show(v);
})();
