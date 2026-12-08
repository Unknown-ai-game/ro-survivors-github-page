import {PARTY_LIMIT} from "./standalone-party-protocol.js";

export const PARTY_WINDOW_STORAGE = "ro-survivors.party-window.v1";

function readCollapsed() {
  try { return JSON.parse(localStorage.getItem(PARTY_WINDOW_STORAGE) ?? "{}").collapsed === true; }
  catch { return false; }
}
function saveCollapsed(collapsed) {
  try { localStorage.setItem(PARTY_WINDOW_STORAGE, JSON.stringify({collapsed})); } catch {}
}

// Classic party window for the south gate: members, leader and readiness at a
// glance, collapsible to its title bar. Battle keeps its own teammate frame.
export function mountPartyWindow({root, jobName = () => "", stageName = () => "", onOpen = () => {}, guard = () => {}}) {
  let collapsed = readCollapsed(), state = {room:null, me:null, connection:"online"};
  const panel = document.createElement("aside");
  panel.id = "town-party-window"; panel.className = "ro-window"; panel.hidden = true;
  panel.setAttribute("aria-label", "隊伍成員");
  const title = document.createElement("div"); title.className = "ro-title";
  const heading = document.createElement("span"); heading.className = "pw-heading";
  const toggle = document.createElement("button");
  toggle.type = "button"; toggle.className = "pw-toggle"; toggle.setAttribute("aria-controls", "town-party-window-body");
  title.append(heading, toggle);
  const body = document.createElement("div"); body.id = "town-party-window-body"; body.className = "pw-body";
  const list = document.createElement("ul"); list.className = "pw-members";
  const footer = document.createElement("div"); footer.className = "pw-footer";
  const trip = document.createElement("span"); trip.className = "pw-trip";
  const open = document.createElement("button");
  open.type = "button"; open.className = "ro-btn small"; open.textContent = "組隊選單"; open.dataset.partyWindow = "open";
  footer.append(trip, open); body.append(list, footer); panel.append(title, body); root.append(panel);

  // Clicks on the window must not walk the character or reach the map.
  panel.addEventListener("pointerdown", event => { guard(); event.stopPropagation(); });
  panel.addEventListener("keydown", event => event.stopPropagation());
  toggle.onclick = () => { collapsed = !collapsed; saveCollapsed(collapsed); render(); };
  open.onclick = () => onOpen();

  const text = value => { try { return String(value ?? ""); } catch { return ""; } };
  function memberRow(member, room) {
    const row = document.createElement("li");
    row.className = "pw-member"; row.dataset.mid = String(member.mid);
    row.classList.toggle("is-me", member.mid === state.me);
    row.classList.toggle("offline", !member.online);
    const leader = document.createElement("span"); leader.className = "pw-leader";
    if (member.mid === room.leader) { leader.textContent = "★"; leader.title = "隊長"; leader.setAttribute("aria-label", "隊長"); }
    else leader.setAttribute("aria-hidden", "true");
    const name = document.createElement("span"); name.className = "pw-name"; name.textContent = member.name;
    if (member.mid === state.me) { const me = document.createElement("small"); me.textContent = "（你）"; name.append(me); }
    const job = document.createElement("span"); job.className = "pw-job";
    try { job.textContent = text(jobName(member.look)); } catch { job.textContent = ""; }
    const status = document.createElement("span"); status.className = "pw-state";
    const key = !member.online ? "offline" : member.ready ? "ready" : "waiting";
    status.dataset.state = key;
    status.textContent = {offline:"重新連線中", ready:"已準備", waiting:"未準備"}[key];
    row.append(leader, name, job, status);
    return row;
  }
  function render() {
    const room = state.room;
    panel.hidden = !room;
    panel.classList.toggle("collapsed", collapsed);
    body.hidden = collapsed;
    toggle.textContent = collapsed ? "□" : "＿";
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", collapsed ? "展開組隊視窗" : "縮小組隊視窗");
    toggle.title = collapsed ? "展開" : "縮小";
    if (!room) return;
    const members = room.members ?? [];
    const ready = members.filter(member => member.online && member.ready).length;
    heading.textContent = collapsed && members.length > 1
      ? `組隊 ${members.length}/${PARTY_LIMIT}・準備 ${ready}/${members.length}`
      : `組隊 ${members.length}/${PARTY_LIMIT}`;
    list.replaceChildren(...members.map(member => memberRow(member, room)));
    let place = "";
    try { place = text(stageName(room.trip?.stage)); } catch {}
    trip.textContent = state.connection !== "online" ? "正在連線戰鬥服務…" : place ? `目的地：${place}` : "";
    panel.dataset.connection = state.connection;
  }
  return Object.freeze({
    update(next) { state = {...state, ...next}; render(); },
    get collapsed() { return collapsed; },
    destroy() { panel.remove(); },
  });
}
