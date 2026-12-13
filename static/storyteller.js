// The grimoire: polls /api/st, renders the top bar, the circle and the right column, posts actions.
// Pure render data comes from stmodel.js / clockmath.js; this file owns the DOM and the Storyteller's UI state.

import { phaseTitle, tokenMarks, seatPositions, nextStepPid, lobbyModel, drawerModel, nightCards, dayModel, messagesModel } from "./stmodel.js";
import { handAngle, handIndex, elapsed, serverNow, clockSound } from "./clockmath.js";
import { sound } from "./sound.js";

const KEY = new URLSearchParams(location.search).get("key") || "";
let S = null, C = {}, SCRIPTS = [], lastVersion = -1, toastTimer = null;
let receivedAt = 0;           // Date.now() when S arrived, to follow the server's clock between polls
let lastHandIdx = null;       // last hand index the dial drew, for the tick sound
let selected = null;          // pid whose drawer is open
let openStep = null;          // night ledger card the Storyteller opened by hand
let mode = "none";            // "none" | "nominator" | "nominee": clicking tokens picks a nomination
let view = "ledger";          // "ledger" | "drawer" | "messages" | "almanac"
let pendingNominator = null;
let logOpen = false, toolsOpen = false;
const dirty = {};             // element id -> value typed but not yet submitted
const voteDraft = {};         // nomination index -> Set of pids

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const cname = id => C[id]?.name ?? "";
const glyph = id => id && C[id]?.icon ? `<span class="glyph" style="--icon:url(/static/icons/${id}.svg)"></span>` : "";
const team = id => ["minion", "demon"].includes(C[id]?.type) ? "evil" : "good";
const tone = id => C[id]?.type === "outsider" ? "outsider" : team(id);
const pname = pid => S.players.find(p => p.pid === pid)?.name ?? "";
const el = id => document.getElementById(id);
const val = id => el(id)?.type === "checkbox" ? el(id).checked : el(id)?.value;
const q = s => `'${s}'`;
const KIND = {townsfolk: "Townsfolk", outsider: "Outsider", minion: "Minion", demon: "Demon"};

function toast(msg) {
  el("toast").innerHTML = `<div class="toast">${esc(msg)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el("toast").innerHTML = "", 5000);
}

async function api(path, body) {
  const res = await fetch(path, body ? {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)} : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || data.detail?.[0]?.msg || res.statusText);
  return data;
}

async function act(action, body = {}, clearPrefix = null) {
  try {
    const before = S?.script?.id;
    S = await api(`/api/st/${action}?key=${encodeURIComponent(KEY)}`, body);
    receivedAt = Date.now();
    // a trailing ":" means "exactly this id" (t-1 must not clear t-10); otherwise a prefix
    if (clearPrefix) Object.keys(dirty).filter(k => clearPrefix.endsWith(":") ? k === clearPrefix.slice(0, -1) : k.startsWith(clearPrefix)).forEach(k => delete dirty[k]);
    lastVersion = S.version;
    if (S.script.id !== before) C = await api("/api/characters");
    render();
    return true;
  } catch (e) { toast(e.message); return false; }
}

async function poll() {
  try {
    const s = await api(`/api/st?key=${encodeURIComponent(KEY)}`);
    receivedAt = Date.now();
    if (s.version !== lastVersion) { S = s; lastVersion = s.version; render(); }
    else S.server_time = s.server_time;
  } catch (e) { toast(e.message); }
}

// --- rendering ---

function fitNames(root) {
  root.querySelectorAll(".token .char").forEach(c => {
    c.style.fontSize = "";
    const maxH = c.parentElement.clientHeight * 0.7;
    let fs = parseFloat(getComputedStyle(c).fontSize);
    while ((c.scrollWidth > c.clientWidth || c.offsetHeight > maxH) && fs > 6) c.style.fontSize = `${fs -= 0.5}px`;
  });
}

function render() {
  if (!S || drag?.moved) return;
  document.body.classList.toggle("day", S.phase !== "night");
  const focusId = document.activeElement?.id;
  if (selected && !S.players.some(p => p.pid === selected)) { selected = null; view = "ledger"; }
  el("topbar").innerHTML = topbar();
  el("square").innerHTML = square();
  el("square").classList.toggle("seating", ["lobby", "setup"].includes(S.phase));
  fitNames(el("square"));
  el("column").innerHTML = column();
  for (const [id, v] of Object.entries(dirty)) {
    const e = el(id);
    if (!e) continue;
    if (e.type === "checkbox") e.checked = v; else e.value = v;
  }
  if (focusId && el(focusId)) el(focusId).focus();
}

function alive() { return S.players.filter(p => p.alive).length; }

function topbar() {
  const u = S.undo;
  const cost = u ? [u.seen ? "phones already showed this" : "", u.phone_picks ? `clears ${u.phone_picks} ${u.phone_picks === 1 ? "pick" : "picks"} made on phones since` : ""].filter(Boolean).join("; ") : "";
  const phones = S.phase === "night" && S.night_check && S.phones.length ? `<span class="phones-strip">
      <span><b>${S.phones_done[0]} of ${S.phones_done[1]}</b> phones done</span>
      ${S.phones_done[0] < S.phones_done[1] && !S.waiting_stopped ? `<span class="dim">waiting: ${esc(S.phones.filter(x => !x.done).map(x => x.name).join(", "))}</span>
        <button class="btn quiet small accent" onclick="act('stop_waiting')">Stop waiting</button>` : ""}</span>` : "";
  const unread = S.unread ? `<button class="btn quiet small accent" onclick="showMessages()">${S.unread} new ${S.unread === 1 ? "message" : "messages"}</button>` : "";
  return `<h1>${esc(S.script.name)}</h1><span class="phase">${esc(phaseTitle(S))}</span>
    <span class="dim">${S.players.length ? `${alive()} of ${S.players.length} alive` : ""}${S.phase === "day" ? ` · ${S.threshold} votes to execute` : ""}</span>
    ${phones}
    <span class="spacer"></span>${unread}
    <button class="btn quiet small" onclick="showAlmanac()" title="A" aria-pressed="${view === "almanac"}">Almanac</button>
    ${u ? `<span class="undo"><button class="btn quiet small" onclick="act('undo')" title="Ctrl or Cmd + Z">Undo: ${esc(u.label)}</button>${cost ? `<span class="cost">${esc(cost[0].toUpperCase() + cost.slice(1))}.</span>` : ""}</span>` : ""}
    ${gear()}`;
}

function gear() {
  const started = ["night", "day"].includes(S.phase);
  return `<details class="gear"><summary aria-label="Game settings">${GEAR}</summary><div class="menu">
    <label><input type="checkbox" ${S.night_check ? "checked" : ""} onchange="act('set_night_check', {on: this.checked})"> Night check (phones tap three icons at night; off for remote games)</label>
    <label>Seconds a seat <select onchange="localStorage.setItem('tb_seat_seconds', this.value)">${[2, 3, 4, 5].map(n => `<option ${n === seatSeconds() ? "selected" : ""}>${n}</option>`).join("")}</select></label>
    <label><input type="checkbox" ${sound.muted() ? "checked" : ""} onchange="sound.mute(this.checked)"> Mute the clock</label>
    ${S.phase === "lobby" ? `<button class="btn quiet small" onclick="changeScript()">Change script</button>` : ""}
    ${started ? `<div class="line"><span class="dim">End the game early</span><button class="btn quiet small" onclick="act('declare_winner', {team:'good'})">Good wins</button><button class="btn quiet small" onclick="act('declare_winner', {team:'evil'})">Evil wins</button></div>` : ""}
  </div></details>`;
}

const GEAR = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"></path></svg>`;

function seatSeconds() { return Number(localStorage.getItem("tb_seat_seconds") || 3); }

function square() {
  const n = S.players.length;
  const pos = seatPositions(n);
  const size = n ? `min(6.4rem, ${Math.round(200 / Math.max(n, 5))}cqmin)` : "6rem";
  const spots = S.players.map((p, i) => {
    const m = tokenMarks(p, S, C);
    const face = p.character
      ? `<span class="char">${glyph(p.character)}${esc(cname(p.character))}${p.believed !== p.character ? `<small>thinks ${esc(cname(p.believed))}</small>` : ""}</span>`
      : `<span class="char"></span>`;
    const cls = [p.character ? tone(p.character) : "blank", p.alive ? "" : "dead", m.lit ? "lit" : "", m.vote === "up" ? "hand" : "",
      selected === p.pid && view === "drawer" ? "selected" : "", mode !== "none" ? "pickme" : ""].join(" ");
    const badge = m.vote === "yes" ? `<span class="vote yes">✓</span>` : m.vote === "no" ? `<span class="vote no">–</span>` : m.vote === "up" ? `<span class="vote up">✋</span>` : "";
    const extra = [];
    if (S.clock && S.clock.state !== "done" && S.clock.nominee === p.pid) extra.push("nominated");
    if (S.hands?.includes(p.pid) && !(S.clock && S.clock.state !== "done")) extra.push("✋");
    return `<div class="spot" style="left:${pos[i].left};top:${pos[i].top}">
      <span class="seatno">${i + 1}</span>
      <button class="token ${cls}" style="--size:${size}" data-pid="${p.pid}" data-seat="${i}" onclick="pick('${p.pid}')" aria-label="${esc(p.name)}${p.character ? ", " + esc(cname(p.character)) : ""}">${face}
        ${!p.alive ? `<span class="shroud" aria-hidden="true"></span>` : ""}
        ${m.pip ? `<span class="pip ${m.pip}" title="${esc(m.pipTitle)}"></span>` : ""}${badge}</button>
      <span class="nameplate ${extra.length ? "nom" : ""}">${esc(p.name)}${extra.length ? " · " + extra.join(" ") : ""}</span>
      ${m.chips.length ? `<div class="reminders">${m.chips.map(c => `<span class="rem ${c.cls}">${esc(c.text)}</span>`).join("")}</div>` : ""}</div>`;
  }).join("");
  return spots + `<div class="center" id="center">${centre()}</div>`;
}

// a clock worth drawing: live, or finished less than ten seconds ago (on the server's clock)
function dialClock() {
  const c = S.clock;
  if (!c || S.phase !== "day") return null;
  if (c.state === "done") {
    const end = c.go_at + c.paused_total + S.players.length * c.seat_seconds;
    if (serverNow(S, receivedAt) > end + 10) return null;
  }
  return c;
}

function countdownDigit(c, now) {
  const left = -elapsed(c, now);
  return left > 0 ? String(Math.min(3, Math.ceil(left))) : "";
}

function dial(c) {
  const seats = S.players.map(p => p.pid);
  const now = serverNow(S, receivedAt);
  const yes = Object.values(c.locked).filter(Boolean).length;
  const done = c.state === "done";
  return `<div class="dial" aria-hidden="true"><div class="hand" id="hand" style="transform: rotate(${handAngle(seats, c, now)}deg)"></div><div class="boss"></div>
      <div class="count" id="count">${countdownDigit(c, now)}</div></div>
    <div class="dial-text"><h2 class="small">${esc(pname(c.nominator))} nominates ${esc(pname(c.nominee))}</h2>
      <p>${done ? `${yes} ${yes === 1 ? "vote" : "votes"} · ${S.threshold} to execute` : `${yes} so far · ${S.threshold} to execute`}</p>
      <p class="tiny">${done ? "Finished" : `${c.seat_seconds} s a seat · Space ${c.state === "paused" ? "resumes" : "pauses"}${c.state === "paused" ? " · paused" : ""}`}</p></div>`;
}

// between polls: move the hand and the countdown on the server's clock; sound at go and at each seat
function tickDial() {
  const c = dialClock();
  const hand = el("hand");
  if (!c && hand) { render(); return; }   // the finished clock's ten seconds are up: back to the phase card
  if (!c || !hand) { lastHandIdx = null; return; }
  const now = serverNow(S, receivedAt);
  const seats = S.players.map(p => p.pid);
  hand.style.transform = `rotate(${handAngle(seats, c, now)}deg)`;
  const idx = c.state === "paused" ? lastHandIdx : handIndex(c, now);
  const count = el("count");
  if (count) count.textContent = countdownDigit(c, now);
  const cue = c.state === "done" ? null : clockSound(lastHandIdx, idx, seats.length, c.state);
  if (cue === "go") sound.chime();
  else if (cue === "tick") sound.tick();
  lastHandIdx = idx;
}

function centre() {
  const c = dialClock();
  if (c) return dial(c);
  if (S.phase === "lobby") {
    return `<img class="qr" src="/qr.svg" alt="QR code to join"><div class="url">${esc(S.join_url)}</div>
      <p>${S.players.length ? `${S.players.length} seated. Drag a token onto another seat to move it there.` : "Scan to take a seat, or send the link."}</p>`;
  }
  if (S.phase === "setup") return `<h2>Setup</h2><p>Tap a token to change its character. Drag it to move its seat.</p>`;
  if (S.phase === "night") return `<h2>Night ${S.night}</h2><p>${alive()} alive. ${nextStepPid(S) ? "The glowing token is next." : "Nothing left to resolve."}</p>`;
  if (S.phase === "day") {
    if (mode !== "none") return `<h2>Nominate</h2><p>${mode === "nominator" ? "Click the player who nominates." : `Click the player ${esc(pname(pendingNominator))} nominates.`}</p>`;
    return `<h2>Day ${S.day}</h2><p>${alive()} alive, ${S.threshold} votes to execute.</p>`;
  }
  return `<h2 class="${S.winner}-text">${S.winner === "good" ? "Good" : "Evil"} wins</h2><p>${esc(S.win_reason)}</p>`;
}

function pick(pid) {
  if (justDragged) { justDragged = false; return; }
  if (mode === "nominator") { pendingNominator = pid; mode = "nominee"; render(); return; }
  if (mode === "nominee") {
    const a = pendingNominator;
    mode = "none"; pendingNominator = null;
    act("nominate", {nominator: a, nominee: pid, spy_as_townsfolk: !!(val("nom-spy") ?? dirty["nom-spy"])});
    return;
  }
  if (S.clock && !["done"].includes(S.clock.state)) {
    act("set_hand", {pid, up: !S.clock.hands.includes(pid)});
    return;
  }
  if (selected === pid && view === "drawer") { selected = null; view = "ledger"; }
  else { selected = pid; view = "drawer"; abilityTarget = null; reminderPicker = false; }
  // the Storyteller has now read what this player wrote
  if (view === "drawer" && (S.threads?.[pid] ?? []).some(m => m.from === "player" && !m.seen)) { act("read_thread", {pid}); return; }
  render();
}

function closeDrawer() { selected = null; view = "ledger"; render(); }
function showMessages() { view = view === "messages" ? "ledger" : "messages"; selected = null; render(); }
function showAlmanac() { view = view === "almanac" ? "ledger" : "almanac"; selected = null; render(); }
function changeScript() { sessionStorage.removeItem("tb_script_chosen"); render(); }

// --- drag a token onto another seat (lobby and setup) ---
let drag = null, justDragged = false;

function seatAt(x, y, rect) {
  const n = S.players.length;
  const angle = Math.atan2(y - (rect.top + rect.height / 2), x - (rect.left + rect.width / 2));
  const turn = ((angle + Math.PI / 2) / (2 * Math.PI) + 1) % 1;
  return Math.round(turn * n) % n;
}

function markTarget(seat) {
  document.querySelectorAll(".spot.target").forEach(e => e.classList.remove("target"));
  if (seat !== null && seat !== drag.from) document.querySelector(`.token[data-seat="${seat}"]`)?.closest(".spot").classList.add("target");
}

function installDrag() {
  const sq = el("square");
  sq.addEventListener("pointerdown", e => {
    const tok = e.target.closest(".token[data-pid]");
    if (!tok || !["lobby", "setup"].includes(S?.phase)) return;
    drag = {pid: tok.dataset.pid, from: Number(tok.dataset.seat), to: null, x0: e.clientX, y0: e.clientY, moved: false, spot: tok.closest(".spot")};
    tok.setPointerCapture(e.pointerId);
  });
  sq.addEventListener("pointermove", e => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
    drag.moved = true;
    const r = sq.getBoundingClientRect();
    drag.spot.classList.add("dragging");
    drag.spot.style.left = `${((e.clientX - r.left) / r.width) * 100}%`;
    drag.spot.style.top = `${((e.clientY - r.top) / r.height) * 100}%`;
    drag.to = seatAt(e.clientX, e.clientY, r);
    markTarget(drag.to);
  });
  const endDrag = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) return;
    justDragged = true;
    setTimeout(() => { justDragged = false; }, 0);
    if (d.to !== null && d.to !== d.from) act("move_player", {pid: d.pid, delta: d.to - d.from});
    else render();
  };
  sq.addEventListener("pointerup", endDrag);
  sq.addEventListener("pointercancel", endDrag);
}

// --- the right column ---

function column() {
  if (view === "drawer" && selected) return drawer();
  if (view === "messages") return messages();
  if (view === "almanac") return almanac();
  if (S.phase === "lobby" && !sessionStorage.getItem("tb_script_chosen")) return picker();
  return ({lobby, setup, night, day, over})[S.phase]() + tools() + logBlock();
}

const BLURB = {
  tb: ["Beginner", "Clear information, one death a night, a Demon that dies when executed. The script every table starts on."],
  bmr: ["Intermediate", "Deaths pile up at night, Minions kill too, and the Demon may not die when you think. For tables that know the game and do not fear dying."],
};

function picker() {
  const cards = SCRIPTS.map(s => `<article class="script-card">
      <h3 class="${s.id === "tb" ? "good-text" : "evil-text"}">${esc(s.name)}</h3>
      <p class="note">${esc(BLURB[s.id]?.[0] ?? "")}</p>
      <p>${esc(BLURB[s.id]?.[1] ?? "")}</p>
      <p class="note">${s.counts.townsfolk} Townsfolk · ${s.counts.outsider} Outsiders · ${s.counts.minion} Minions · ${s.counts.demon} ${s.counts.demon === 1 ? "Demon" : "Demons"}</p>
      <button class="btn ${s.id === S.script.id ? "" : "quiet"}" onclick="chooseScript('${esc(s.id)}')">${s.id === S.script.id ? "Continue with" : "Run"} ${esc(s.name)}</button></article>`).join("");
  return `<h2>Which script tonight?</h2><p class="lede">${S.players.length ? `${S.players.length} seated; nothing is dealt yet, so the script can still change.` : "Players join after this."}</p>${cards}`;
}

async function chooseScript(id) {
  if (id === S.script.id || await act("set_script", {script: id})) { sessionStorage.setItem("tb_script_chosen", "1"); render(); }
}

async function copyLink() {
  try { await navigator.clipboard.writeText(S.join_url); toast("Link copied"); } catch { toast("Could not copy; select the link instead"); }
}

function opts(list, chosen, blank) {
  return (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
    list.map(([v, label]) => `<option value="${esc(v)}" ${v === chosen ? "selected" : ""}>${esc(label)}</option>`).join("");
}
const playerOpts = (filter = () => true, chosen, blank) =>
  opts(S.players.filter(filter).map(p => [p.pid, p.name + (p.alive ? "" : " (dead)")]), chosen, blank);
const charOpts = (chosen, type) =>
  opts(Object.entries(C).filter(([, c]) => !type || c.type === type).map(([id, c]) => [id, c.name]), chosen);

function bluffOpts(chosen) {
  const held = new Set(S.players.flatMap(p => [p.character, p.believed]));
  return opts(Object.entries(C).filter(([id, c]) => id === chosen || (["townsfolk", "outsider"].includes(c.type) && !held.has(id)))
    .map(([id, c]) => [id, c.name]), chosen);
}

function roleDetails(p) {
  const c = C[p.character];
  if (!c) return "";
  let h = `<div class="details"><div class="role ${tone(p.character)}-text">${glyph(p.character)}${esc(c.name)}</div>
    <div class="kind">${KIND[c.type]}, ${team(p.character)} team</div><p>${esc(c.ability)}</p>`;
  if (p.believed && p.believed !== p.character) {
    const b = C[p.believed];
    h += `<div class="believed"><div class="kind">Thinks they are the ${esc(b.name)}. Their ability does not work.</div><p>${esc(b.ability)}</p></div>`;
  }
  if (p.reminders.length) h += `<div class="kind">Right now: ${esc(p.reminders.join(", "))}.</div>`;
  return h + `</div>`;
}

// --- the token drawer ---
let shootTarget = null, abilityTarget = null, reminderPicker = false;

function drawer() {
  const p = S.players.find(x => x.pid === selected);
  const d = drawerModel(p, S, C);
  const id = p.pid;
  const head = `<div class="drawer-head"><button class="btn quiet small dim" onclick="closeDrawer()">← Back</button><button class="btn quiet small dim" onclick="closeDrawer()" aria-label="Close">✕</button></div>
    <h2>${esc(d.name)} <span class="seat">seat ${d.seat}</span></h2>`;
  if (S.phase === "lobby" || S.phase === "setup") return head + lobbyDrawer(p);
  if (S.phase === "over") return head + roleDetails(p);
  const role = d.role ? `<div class="role-line ${d.role.team}-text">${glyph(d.role.id)}${esc(d.role.name)} <span class="note">${esc(d.role.kind)}, ${d.role.team} team${d.thinks ? ` · thinks they are the ${esc(d.thinks)}` : ""}</span></div>
    <p class="note" style="color:var(--ink)">${esc(d.role.ability)}</p>` : "";
  const status = `<div class="toggles">${d.status.map(s => `<button class="tog" aria-pressed="${s.on}" onclick="act('${s.action.name}', ${JSON.stringify(s.action.body).replace(/"/g, "&quot;")})">${esc(s.label)}</button>`).join("")}</div>`;
  const rems = `<h3>Reminders</h3><div class="chips">${d.reminders.map(r => `<span class="rem ${r.cls} big">${esc(r.text)} <button class="x" aria-label="Remove ${esc(r.text)}" onclick="act('set_reminder', {pid:${q(id)}, text:${q(r.text)}, on:false})">✕</button></span>`).join("")}
      <button class="btn quiet small" onclick="ui.picker(${!reminderPicker})">+ Reminder</button></div>
    ${reminderPicker ? `<div class="chips picker">${d.options.map(t => `<button class="tog" onclick="ui.picker(false); act('set_reminder', {pid:${q(id)}, text:${q(t)}, on:true})">${esc(t)}</button>`).join("")}</div>` : ""}`;
  const exempt = d.showExempt ? `<h3>Night check</h3><label class="line note"><input type="checkbox" ${d.exempt ? "checked" : ""} onchange="act('set_exempt', {pid:${q(id)}, on:this.checked})"> Exempt from the night check (a remote player)</label>` : "";
  const night = S.phase === "night";
  const thread = `<h3>Thread with ${esc(d.name)}</h3>
    <div class="thread">${d.thread.slice(-6).map(m => `<div class="bub ${m.from === "player" ? "them" : "me"}">${esc(m.text)}</div>`).join("") || `<p class="note">Nothing yet.</p>`}</div>
    <div class="line"><input id="msg-${id}" placeholder="Message ${esc(d.name)}" style="flex:1" autocomplete="off">
      <button class="btn small" onclick="act('message', {pid:${q(id)}, text: val('msg-${id}')}, 'msg-${id}')">${night ? "Hold until dawn" : "Send"}</button>
      ${night ? `<button class="btn quiet small" onclick="act('message', {pid:${q(id)}, text: val('msg-${id}'), now: true}, 'msg-${id}')">Send now</button>` : ""}</div>`;
  const change = `<details class="tools"><summary>Change character</summary><div class="line"><select id="ch-${id}">${charOpts(p.character)}</select>
      <button class="btn quiet small" onclick="act('set_character', {pid:${q(id)}, character: val('ch-${id}')}, 'ch-${id}')">Change</button></div></details>`;
  return head + role + status + abilityBlock(p, d) + rems + exempt + thread + change;
}

function lobbyDrawer(p) {
  const id = p.pid;
  let body = `<div class="acts"><button class="btn quiet small" onclick="act('move_player', {pid:${q(id)}, delta:-1})">Move anticlockwise</button>
      <button class="btn quiet small" onclick="act('move_player', {pid:${q(id)}, delta:1})">Move clockwise</button></div>`;
  if (S.phase === "lobby") body += `<div class="acts"><button class="btn quiet small" onclick="act('remove_player', {pid:${q(id)}})">Remove from the game</button></div>`;
  if (S.phase === "setup") {
    body += `<label class="field"><span>Character</span><select onchange="act('set_character', {pid:${q(id)}, character:this.value})">${charOpts(p.character)}</select></label>`;
    if (C[p.character]?.fake) body += `<label class="field"><span>Believes they are</span><select onchange="act('set_character', {pid:${q(id)}, character:${q(p.character)}, believed:this.value})">${charOpts(p.believed, C[p.character].fake)}</select></label>`;
    body += roleDetails(p);
  }
  return body;
}

function abilityBlock(p, d) {
  const a = d.ability;
  if (!a.title) return "";
  const id = p.pid;
  let action = "";
  const targets = (filter) => S.players.filter(x => x.pid !== id && filter(x)).map(x =>
    `<button class="pick" aria-pressed="${abilityTarget === x.pid}" onclick="ui.target(${q(x.pid)})">${glyph(x.character)}${esc(x.name)}</button>`).join("");
  if (a.kind === "shoot") {
    action = `<p class="note">${esc(p.name)} shoots at</p><div class="picks">${targets(x => x.alive)}</div>
      <label class="line note"><input type="checkbox" id="recluse-${id}"> The Recluse registers as the Demon</label>
      <div class="acts"><button class="btn small" ${abilityTarget ? "" : "disabled"} onclick="ui.target(null); act('day_ability', {pid:${q(id)}, options:{target:${q(abilityTarget)}, recluse_as_demon: val('recluse-${id}')}})">Resolve the shot</button></div>`;
  } else if (a.kind === "gossip") {
    action = `<p class="note">Was today's statement true? If so, you pick who dies tonight.</p>
      <div class="acts"><button class="btn small" onclick="act('day_ability', {pid:${q(id)}, options:{true:true}})">True</button><button class="btn quiet small" onclick="act('day_ability', {pid:${q(id)}, options:{true:false}})">False</button></div>`;
  } else if (a.kind === "moonchild") {
    action = `<p class="note">${esc(p.name)} chooses, out loud</p><div class="picks">${targets(x => x.alive)}</div>
      <div class="acts"><button class="btn small" ${abilityTarget ? "" : "disabled"} onclick="ui.target(null); act('day_ability', {pid:${q(id)}, options:{target:${q(abilityTarget)}}})">Record the choice</button></div>`;
  }
  return `<div class="card-soft"><div class="line" style="justify-content:space-between;margin:0"><span class="disp">${esc(a.title)}</span><span class="state">${esc(a.state)}</span></div>
    ${a.note ? `<p class="note">${esc(a.note)}</p>` : ""}${action}</div>`;
}

function messages() {
  const rows = messagesModel(S).map(m => `<button class="msg-row ${m.unread ? "unread" : ""}" onclick="ui.openDrawer(${q(m.pid)})">
      <span class="who">${esc(m.name)}${m.unread ? `<span class="badge">${m.unread}</span>` : ""}</span><span class="last">${esc(m.last) || "<i>nothing yet</i>"}</span></button>`).join("");
  return `<div class="drawer-head"><button class="btn quiet small dim" onclick="showMessages()">← Back</button></div><h2>Messages</h2>
    <p class="lede">One thread per player. Opening a thread marks what they wrote as seen on their phone.</p>${rows}`;
}

function almanac() {
  const label = {townsfolk: "Townsfolk", outsider: "Outsiders", minion: "Minions", demon: "Demons"};
  const groups = Object.entries(label).map(([t, l]) => `<h3>${l}</h3><dl>${Object.entries(C).filter(([, c]) => c.type === t).map(([id, c]) =>
    `<dt class="${tone(id)}-text">${glyph(id)}${esc(c.name)}</dt><dd>${esc(c.summary)}${c.hint ? `<span class="hint">${esc(c.hint)}</span>` : ""}</dd>`).join("")}</dl>`).join("");
  return `<div class="drawer-head"><button class="btn quiet small dim" onclick="showAlmanac()">← Back</button></div><h2>Almanac</h2>
    <p class="lede">Every character in ${esc(S.script.name)}, with your notes. A opens and closes this; Esc closes it.</p><div class="almanac">${groups}</div>`;
}

function lobby() {
  const m = lobbyModel(S);
  const seated = m.seated.map(s => `<div class="row-line"><b>${s.seat}</b> ${esc(s.name)}${s.phone ? "" : ` <span class="tag">no phone</span>`}
      <button class="btn quiet small dim" style="margin-left:auto" onclick="act('remove_player', {pid:${q(s.pid)}})">Remove</button></div>`).join("");
  return `<h2>Gather the players</h2>
    <p class="lede">Scan the code at the table, or send the link. Then drag the tokens so the circle matches the real table, clockwise.</p>
    <div class="linkbox"><span>${esc(S.join_url)}</span><button class="btn quiet small" onclick="copyLink()">Copy link</button></div>
    <h3>Seated, clockwise</h3>
    ${seated || `<p class="note">Nobody yet.</p>`}
    <div class="line"><input id="add-name" placeholder="Someone without a phone" style="flex:1"><button class="btn quiet small" onclick="act('add_player', {name: val('add-name')}, 'add-')">Seat them</button></div>
    <p class="note">You read their character and night info to them yourself.</p>
    <div class="card-accent"><h3>Deal</h3>
      <p class="note">${esc(m.why)} Night check is ${S.night_check ? "on; turn it off in settings for remote games" : "off: phones are not waited for"}.</p>
      <button class="btn" ${m.canDeal ? "" : "disabled"} onclick="act('deal')">Deal characters</button></div>`;
}

function setup() {
  const types = ["townsfolk", "outsider", "minion", "demon"];
  const plural = {townsfolk: "Townsfolk", outsider: "Outsiders", minion: "Minions", demon: "Demon"};
  const counts = types.map(t => `${S.players.filter(p => C[p.character]?.type === t).length} ${plural[t]}`).join(", ");
  const rh = S.script.id === "tb" ? `<label class="field"><span>Fortune Teller's red herring</span><select id="rh">${playerOpts(p => team(p.character) === "good", S.red_herring)}</select></label>` : "";
  return `<h2>Check the deal</h2>
    <p class="lede">${counts}. Tap any token to swap its character. Nobody sees anything until you start.</p>
    ${S.warnings.map(w => `<div class="warn">${esc(w)}</div>`).join("")}
    ${rh}
    <div class="field"><span>Demon bluffs: good characters nobody holds</span><div class="line">${[0, 1, 2].map(i => `<select id="bluff-${i}" aria-label="Bluff ${i + 1}">${bluffOpts(S.bluffs[i])}</select>`).join("")}</div>
      ${S.bluff_problems.map(w => `<div class="warn">${esc(w)}</div>`).join("")}</div>
    <button class="btn quiet small" onclick="act('set_setup', {red_herring: val('rh') || null, bluffs: [0,1,2].map(i => val('bluff-'+i))}, 'bluff-')">Save ${S.script.id === "tb" ? "red herring and " : ""}bluffs</button>
    <h3>Begin</h3>
    <div class="line"><button class="btn" ${S.bluff_problems.length ? "disabled" : ""} onclick="act('start_game')">Start the first night</button>
      <button class="btn quiet" onclick="act('deal', {}, 'bluff-')">Deal again</button></div>`;
}

// --- the night ledger ---

function extraInput(i, x, s) {
  const id = `x-${i}-${x.id}`;
  if (x.kind === "player") return `<label class="field"><span>${esc(x.label)}</span><select id="${id}">${playerOpts(() => true, "", x.blank)}</select></label>`;
  if (x.kind === "character") return `<label class="field"><span>${esc(x.label)}</span><select id="${id}">${x.blank ? `<option value="">${esc(x.blank)}</option>` : ""}${charOpts(x.value ?? "")}</select></label>`;
  return "";   // yesno renders as two primary buttons
}

function extrasArgs(i, c) {
  return c.extras.filter(x => x.kind !== "yesno").map(x => `, ${x.id}: val('x-${i}-${x.id}') || null`).join("");
}

function stepCard(c) {
  const i = c.i;
  const head = `<button class="head" onclick="ui.open(${c.state === "open" ? -1 : i})" aria-expanded="${c.state === "open"}">
      <span><span class="stitle">${esc(c.title)}</span> <span class="note inline">· ${esc(c.who)}</span></span><span class="pill ${c.pill.cls}">${esc(c.pill.text)}</span></button>`;
  const num = `<span class="num ${c.state}">${c.state === "done" ? "✓" : i + 1}</span>`;
  if (c.state !== "open") {
    const reopen = c.state === "done" || c.state === "skipped" ? `<button class="btn quiet small dim" onclick="act('finish_step', {step:${i}, done:false})">Reopen</button>` : "";
    return `<li class="step ${c.state}">${num}${head}${c.result ? `<div class="result">${esc(c.result)} ${reopen}</div>` : ""}</li>`;
  }
  const k = c.controls;
  let body = `<p class="note">${esc(c.hint)}</p>`;
  if (k.impaired) body += `<p><span class="flag">Drunk or poisoned</span> <span class="note inline">Their information may be false.</span></p>`;
  let primary = "";
  if (k.kind === "choose") {
    const selects = [...Array(k.selects).keys()].map(n => `<select id="c-${i}-${n}" aria-label="Pick ${n + 1}">${playerOpts(() => true, k.values[n] ?? "", k.variable ? "Nobody" : "Pick a player")}</select>`).join("");
    body += `<div class="line">${selects}${k.askAgain ? `<button class="btn quiet small" onclick="act('ask', {step:${i}})">Ask again</button>` : ""}</div>
      ${k.variable ? `<p class="note">${c.key === "po" ? "Nobody, one player, or three after a night of nobody." : "They may choose nobody: leave it on Nobody."}</p>` : ""}
      ${k.extras.map(x => extraInput(i, x)).join("")}`;
    const picks = `[${[...Array(k.selects).keys()].map(n => `val('c-${i}-${n}')`).join(",")}].filter(Boolean)`;
    const apply = `act('resolve', {step:${i}, choices:${picks}${extrasArgs(i, k)}}, 'c-${i}-').then(() => Object.keys(dirty).filter(x => x.startsWith('x-${i}-')).forEach(x => delete dirty[x]))`;
    if (k.text === null) primary = `<button class="btn small primary" onclick="${apply}">Apply</button>`;
    else {
      // the pick is applied and produced information: hold the (editable) text for dawn
      body += `<label class="field"><span>What they learn (edit if someone is drunk, poisoned, or misregisters)</span><textarea id="t-${i}">${esc(k.text)}</textarea></label>`;
      primary = `<button class="btn small primary" onclick="ui.open(null, false); act('send', {step:${i}, text: val('t-${i}')}, 't-${i}:')">Hold for dawn</button>
        <button class="btn quiet small" onclick="${apply}">Apply again</button>`;
    }
  } else if (k.kind === "storyteller") {
    body += `<p class="question">${esc(k.question)}</p>${k.extras.filter(x => x.kind !== "yesno").map(x => extraInput(i, x)).join("")}`;
    const yesno = k.extras.find(x => x.kind === "yesno");
    primary = yesno
      ? `<button class="btn small primary" onclick="ui.open(null, false); act('resolve', {step:${i}, choices:[], ${yesno.id}:true})">Yes</button>
         <button class="btn quiet small" onclick="ui.open(null, false); act('resolve', {step:${i}, choices:[], ${yesno.id}:false})">No</button>`
      : `<button class="btn small primary" onclick="ui.open(null, false); act('resolve', {step:${i}, choices:[]${extrasArgs(i, k)}})">${esc(k.primary)}</button>`;
  } else {
    // info and meetings: work it out, then hold the (editable) text for dawn
    if (k.text !== null) body += `<label class="field"><span>What they learn (edit if someone is drunk, poisoned, or misregisters)</span><textarea id="t-${i}">${esc(k.text)}</textarea></label>`;
    primary = k.text === null
      ? `<button class="btn small primary" onclick="act('resolve', {step:${i}, choices:[]})">${esc(k.primary)}</button>`
      : `<button class="btn small primary" onclick="ui.open(null, false); act('send', {step:${i}, text: val('t-${i}')}, 't-${i}:')">${esc(k.primary)}</button>`;
  }
  if (k.waitsFor) primary = `<span class="note inline">${esc(k.waitsFor)} goes first in the night order: resolve or skip that step.</span>`;
  body += `<div class="line">${primary}<button class="btn quiet small" style="margin-left:auto" onclick="ui.open(null, false); act('finish_step', {step:${i}, done:true})">Skip</button></div>`;
  return `<li class="step open">${num}${head}${body}</li>`;
}

function night() {
  const n = nightCards(S, C, openStep);
  const strip = n.phones.show ? `<div class="phones">${S.phones.map(x => `<span class="phone ${x.done || n.phones.stopped ? "" : "wait"}">${esc(x.name)}</span>`).join("")}</div>` : "";
  const waitNote = n.dawn.waiting.length ? `<p class="note red">Waiting for ${esc(n.dawn.waiting.join(", "))}, or stop waiting in the top bar.</p>` : "";
  const round2 = n.secondRound.show ? `<h3>Second round</h3>${n.secondRound.done ? `<p class="note">Every phone has buzzed a second time.</p>`
      : `<p class="note">The Demon's kill buzzes every phone again; a step that only wakes after a death gets its prompt then.</p><button class="btn quiet small" ${n.secondRound.blocked ? "disabled" : ""} onclick="act('second_round')">Buzz every phone now</button>`}` : "";
  const deaths = n.dawn.deaths.length ? n.dawn.deaths.map(d => `<p class="death ${d.linked ? "linked" : ""}"><b>${esc(d.name)}</b> <span class="note inline">${esc(d.cause)}</span></p>`).join("") : `<p class="note">Nobody has died yet tonight.</p>`;
  const pending = n.dawn.pending.map(d => `<div class="line"><span><b>${esc(d.name)}</b> <span class="note inline">${esc(d.why)}</span></span>
      <button class="btn small" onclick="act('confirm_death', {index:${d.index}, dies:true})">Dies</button><button class="btn quiet small" onclick="act('confirm_death', {index:${d.index}, dies:false})">Survives</button></div>`).join("");
  return `${strip}<h2>Tonight, in order</h2>
    <p class="lede">Only the open step needs you. Enter applies it, ↑ ↓ move, S skips.</p>
    ${n.cards.length ? `<ol class="order">${n.cards.map(stepCard).join("")}</ol>` : `<p class="note">Nobody has anything to do tonight.</p>`}
    ${n.notTonight.length ? `<p class="note">Not tonight: ${n.notTonight.map(x => `${esc(x.title)} (${esc(x.who)}, ${esc(x.why)})`).join(" · ")}</p>` : ""}
    ${round2}
    <div class="card-accent"><h3>Dawn</h3>${deaths}${pending}
      <p class="note">${n.dawn.held ? `${n.dawn.held} ${n.dawn.held === 1 ? "message is" : "messages are"} held for dawn; everyone else gets "Nothing to report".` : `Everyone without news gets "Nothing to report".`}</p>
      ${waitNote}<button class="btn" ${n.dawn.blocked || n.dawn.pending.length ? "disabled" : ""} onclick="ui.open(null, false); act('start_day')">Deliver everything and start day ${S.day + 1}</button></div>`;
}

// shortcuts only when nothing is focused: a focused button or field keeps its own Enter and Space
const idleFocus = () => !document.activeElement || document.activeElement === document.body;

function nightKey(e) {
  if (S?.phase !== "night" || view !== "ledger" || !idleFocus() || e.metaKey || e.ctrlKey || e.altKey) return false;
  const n = nightCards(S, C, openStep);
  const idx = n.cards.findIndex(c => c.state === "open");
  if (e.key === "Enter") { document.querySelector(".step.open .primary")?.click(); return true; }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const next = n.cards[idx + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) ui.open(next.i);
    return true;
  }
  if (e.key.toLowerCase() === "s" && idx >= 0) { act("finish_step", {step: n.cards[idx].i, done: true}); return true; }
  return false;
}

function toggleVote(key, pid) {
  const set = voteDraft[key];
  set.has(pid) ? set.delete(pid) : set.add(pid);
  render();
}

// --- the day ledger ---

function nominationCard(n) {
  const i = n.i;
  const chip = x => `<span class="chip ${x.yes || x.up ? "yes" : ""} ${x.ghost ? "ghost" : ""}">${esc(x.name)}</span>`;
  let controls = "";
  if (n.state === "idle") controls = `<button class="btn small" onclick="act('start_clock', {nomination:${i}, seat_seconds: ${seatSeconds()}})">Start the clock</button>`;
  else if (n.state === "countdown" || n.state === "running") controls = `<button class="btn small" onclick="act('pause_clock')">Pause</button><button class="btn quiet small" onclick="act('restart_clock')">Restart</button><button class="btn quiet small" onclick="act('stop_clock')">Stop</button>`;
  else if (n.state === "paused") controls = `<button class="btn small" onclick="act('resume_clock')">Resume</button><button class="btn quiet small" onclick="act('restart_clock')">Restart</button><button class="btn quiet small" onclick="act('stop_clock')">Stop</button>`;
  const pill = {idle: ["Not started", "calm"], countdown: ["Starting", ""], running: ["Clock running", "wait"], paused: ["Paused", "calm"], done: ["Finished", "calm"], recorded: [`${n.votes} ${n.votes === 1 ? "vote" : "votes"}${n.votes >= n.threshold ? ", enough" : ""}`, n.votes >= n.threshold ? "wait" : "calm"]}[n.state];
  const live = ["countdown", "running", "paused"].includes(n.state);
  const nom = S.nominations_full[i];
  // the draft is keyed by the recorded tally too, so a clock's auto-record reseeds it
  const dk = `${i}:${nom.votes}`;
  voteDraft[dk] ??= new Set(nom.voters);
  const eligible = S.players.filter(p => p.alive || p.ghost_vote || nom.voters.includes(p.pid));
  const rerecord = n.state === "recorded" || n.state === "idle" ? `<details class="tools small"><summary>${n.state === "recorded" ? "Re-record by hand" : "Record by hand instead"}</summary>
      <div class="chips">${eligible.map(p => `<button class="chip ${p.alive ? "" : "ghost"}" aria-pressed="${voteDraft[dk].has(p.pid)}" onclick="toggleVote('${dk}', '${p.pid}')">${esc(p.name)}</button>`).join("")}</div>
      <button class="btn quiet small" onclick="act('record_votes', {nomination:${i}, voters:[...voteDraft['${dk}']]}).then(() => delete voteDraft['${dk}'])">Record ${voteDraft[dk].size} ${voteDraft[dk].size === 1 ? "vote" : "votes"}</button></details>` : "";
  return `<div class="card-soft ${live ? "live" : ""}">
    <div class="line" style="justify-content:space-between;margin:0"><span class="disp">${esc(n.text)}</span><span class="pill ${pill[1]}">${esc(pill[0])}</span></div>
    ${live || n.state === "done" ? `<p class="note">Locked as the hand passes: ${n.locked.map(chip).join("") || "nobody yet"}</p>
      <p class="note">Still to pass: ${n.pending.map(chip).join("") || "nobody"}</p>` : ""}
    ${n.butlerWarn ? `<p class="note red">${esc(n.butlerWarn)}</p>` : ""}
    ${live || n.state === "done" ? `<p><b>${n.tally}</b> so far · ${n.threshold} to execute</p>` : ""}
    <div class="line">${controls}${live ? `<span class="note inline" style="margin-left:auto">${seatSeconds()} s a seat · click a token to raise its hand</span>` : ""}</div>
    ${rerecord}</div>`;
}

function day() {
  const m = dayModel(S, C);
  const hands = m.hands.length ? m.hands.map(h => `<div class="row-line"><span><b>${esc(h.name)}</b> <span class="note inline">wants to nominate</span></span>
      <span style="margin-left:auto;display:flex;gap:.4rem"><button class="btn small" onclick="ui.nominateFrom(${q(h.pid)})">Nominate…</button><button class="btn quiet small" onclick="act('set_hand', {pid:${q(h.pid)}, up:false})">Lower</button></span></div>`).join("")
    : `<p class="note">Nobody has a hand up.</p>`;
  const spy = `<label class="note inline"><input type="checkbox" id="nom-spy"> A Spy nominating the Virgin registers as Townsfolk</label>`;
  const nominate = mode !== "none"
    ? `<p class="note hint">${mode === "nominator" ? "Click the player who nominates." : `Now click the player ${esc(pname(pendingNominator))} nominates.`} <button class="btn quiet small" onclick="ui.cancelPick()">Cancel</button></p><div class="line">${spy}</div>`
    : `<div class="line"><button class="btn quiet small" onclick="ui.nominateFrom(null)">Nominate by clicking tokens</button>${spy}</div>`;
  const abilities = m.abilities.length ? m.abilities.map(a => `<div class="row-line"><span><b>${esc(a.label.split(",")[0])}</b> <span class="note inline">· ${esc(a.name)}${a.label.includes(",") ? "," + esc(a.label.split(",").slice(1).join(",")) : ""}</span></span>
      <button class="btn quiet small" style="margin-left:auto" onclick="ui.openDrawer(${q(a.pid)})">${a.kind === "shoot" ? "Shoot…" : a.kind === "gossip" ? "True / false" : "Choose…"}</button></div>`).join("") : `<p class="note">Nothing to use today.</p>`;
  const pending = m.dusk.pending.map(d => `<div class="line"><span><b>${esc(d.name)}</b> <span class="note inline">${esc(d.why)}</span></span>
      <button class="btn small" onclick="act('confirm_death', {index:${d.index}, dies:true})">Dies</button><button class="btn quiet small" onclick="act('confirm_death', {index:${d.index}, dies:false})">Survives</button></div>`).join("");
  return `<h2>Day ${S.day}</h2>
    <ul class="crier">${m.announcements.map(a => `<li>${esc(a)}</li>`).join("")}</ul>
    <h3>Hands up</h3>${hands}${nominate}
    <h3>Nominations</h3>${m.nominations.map(nominationCard).join("") || `<p class="note">No nomination yet.</p>`}
    <h3>Abilities today</h3>${abilities}
    <div class="card-accent"><h3>Dusk</h3>${m.dusk.mastermind ? `<p class="note red">The Mastermind's extra day: an execution now ends the game for the executed player's team.</p>` : ""}
      <p class="note">${esc(m.dusk.text)}</p>${pending}
      <button class="btn ${m.dusk.text.startsWith("Nobody") ? "quiet" : ""}" ${m.dusk.canEnd ? "" : "disabled"} onclick="Object.keys(voteDraft).forEach(k => delete voteDraft[k]); act('end_day')">End the day</button></div>`;
}

function over() {
  return `<h2 class="verdict ${S.winner}-text">${S.winner === "good" ? "Good" : "Evil"} wins</h2>
    <p class="lede">${esc(S.win_reason)} Every character is now revealed on players' phones.</p>
    <div class="line"><button class="btn" onclick="ui.deselect(); act('reset')">New game, same players</button>
      <button class="btn quiet" onclick="act('reset').then(ok => ok && changeScript())">Change script</button></div>`;
}

function tools() {
  if (S.phase !== "night" && S.phase !== "day") return "";
  return `<details class="tools" ${toolsOpen ? "open" : ""} ontoggle="ui.tools(this.open)"><summary>Setup secrets</summary>
    <p class="note">Bluffs: ${S.bluffs.map(cname).join(", ")}.${S.red_herring ? ` Red herring: ${esc(pname(S.red_herring))}.` : ""}</p></details>`;
}

function logBlock() {
  if (!S.log.length) return "";
  return `<details class="log" ${logOpen ? "open" : ""} ontoggle="ui.log(this.open)"><summary>Everything that has happened</summary>
    <ol reversed>${S.log.slice().reverse().map(l => `<li>${esc(l)}</li>`).join("")}</ol></details>`;
}

// --- wiring ---

// inline handlers in the templates reach module state through these
const ui = {
  open(i, rerender = true) { openStep = i; if (rerender) render(); },
  nominateFrom(pid) { pendingNominator = pid; mode = pid ? "nominee" : "nominator"; selected = null; view = "ledger"; render(); },
  cancelPick() { mode = "none"; pendingNominator = null; render(); },
  openDrawer(pid) {
    selected = pid; view = "drawer"; abilityTarget = null;
    if ((S.threads?.[pid] ?? []).some(m => m.from === "player" && !m.seen)) act("read_thread", {pid}); else render();
  },
  target(pid) { abilityTarget = pid; render(); },
  picker(on) { reminderPicker = on; render(); },
  tools(v) { toolsOpen = v; },
  log(v) { logOpen = v; },
  deselect() { selected = null; view = "ledger"; },
};
Object.assign(window, {act, pick, closeDrawer, showMessages, showAlmanac, changeScript, chooseScript, copyLink, toggleVote, val, voteDraft, dirty, sound, render, ui});

document.addEventListener("input", e => { if (e.target.id) dirty[e.target.id] = e.target.type === "checkbox" ? e.target.checked : e.target.value; });
document.addEventListener("pointerdown", () => sound.unlock(), {once: true});
function spaceKey() {
  if (S?.phase !== "day" || !idleFocus()) return false;
  const c = S.clock && S.clock.state !== "done" ? S.clock : null;
  if (c) { act(c.state === "paused" ? "resume_clock" : "pause_clock"); return true; }
  const idle = S.nominations_full.findIndex(n => n.votes === null && !n.clock);
  if (idle >= 0) { act("start_clock", {nomination: idle, seat_seconds: seatSeconds()}); return true; }
  return false;
}

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && view !== "ledger") { closeDrawer(); return; }
  if (e.key === " " && spaceKey()) { e.preventDefault(); return; }
  if (e.key.toLowerCase() === "a" && idleFocus() && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); showAlmanac(); return; }
  if (nightKey(e)) { e.preventDefault(); return; }
  if (e.key.toLowerCase() !== "z" || !(e.metaKey || e.ctrlKey) || e.shiftKey) return;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) || !S?.undo) return;
  e.preventDefault();
  act("undo");
});
addEventListener("resize", () => el("square") && fitNames(el("square")));

installDrag();
Promise.all([api("/api/scripts"), api("/api/characters")]).then(([s, c]) => { SCRIPTS = s; C = c; lastVersion = -1; poll(); });
setInterval(poll, 1200);
setInterval(tickDial, 100);
