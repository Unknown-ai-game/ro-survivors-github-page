// Downstream QA only. Never write this output into the game's build directory.
export function instrumentQaBundle(source) {
  const edits = [
    [
      "hurtPlayer(e,t,s=!1){",
      "hurtPlayer(e,t,s=!1){if(globalThis.__RO_QA__?.lockHp)return;",
    ],
    [
      "W.advance(u.deltaMS/1e3*(tr>0&&W.endless?lW(W):qc))",
      "W.advance(u.deltaMS/1e3*(globalThis.__RO_QA__?.speed===5?5:(tr>0&&W.endless?lW(W):qc)))",
    ],
    [
      "Co.STEP*5",
      "Co.STEP*(globalThis.__RO_QA__?.speed===5?25:5)",
    ],
  ];
  for (const [anchor, replacement] of edits) {
    if (source.split(anchor).length !== 2) {
      throw new Error(`QA 注入點已改變或不唯一，拒絕啟動：${anchor}`);
    }
    source = source.replace(anchor, replacement);
  }
  return `${source}\n;globalThis.__RO_QA__?.attach();\n`;
}

// Serialized by Playwright into this session only; no game imports or disk writes.
export function installQaPanel({ origin, lockHp, speed }) {
  if (location.origin !== origin || window !== window.top) return;
  const state = { lockHp, speed, attached: false, attach() { state.attached = true; refresh(); } };
  Object.defineProperty(globalThis, "__RO_QA__", { value: state });
  let hp, pace, status;
  function refresh() {
    if (!status) return;
    hp.checked = state.lockHp;
    pace.checked = state.speed === 5;
    hp.disabled = pace.disabled = !state.attached;
    status.textContent = state.attached
      ? `鎖血${state.lockHp ? "開" : "關"} · ${state.speed === 5 ? "實際 5 倍速（覆蓋遊戲倍率）" : "遊戲原速"}`
      : "等待 QA 注入；尚未啟用";
  }
  function mount() {
    const host = document.createElement("aside");
    host.id = "ro-qa-panel";
    host.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;max-width:calc(100vw - 16px);";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host{color-scheme:dark;font:14px/1.5 system-ui,sans-serif}
        details{box-sizing:border-box;background:#171b24;color:#fff;border:2px solid #ffd369;border-radius:8px;padding:8px 12px;max-width:340px}
        summary{cursor:pointer;font-weight:700;color:#ffd369}
        label{display:block;cursor:pointer;margin-top:6px}
        input{accent-color:#ffd369;margin-right:6px}
        input:focus-visible,summary:focus-visible{outline:2px solid #fff;outline-offset:3px}
        p{margin:4px 0 0}small{display:block;color:#e0e4ec}
      </style>
      <details open>
        <summary>QA 測試瀏覽器</summary>
        <p role="status" aria-live="polite"></p>
        <label><input id="qa-lock-hp" type="checkbox" disabled>鎖血（免受傷害，不補血）</label>
        <label><input id="qa-speed" type="checkbox" disabled>5 倍速（關閉恢復遊戲原速）</label>
        <small>暫存角色，關閉視窗即丟棄。對外連線已阻擋。</small>
      </details>`;
    hp = root.querySelector("#qa-lock-hp");
    pace = root.querySelector("#qa-speed");
    status = root.querySelector('[role="status"]');
    hp.addEventListener("change", () => { state.lockHp = hp.checked; refresh(); });
    pace.addEventListener("change", () => { state.speed = pace.checked ? 5 : 1; refresh(); });
    for (const event of ["keydown", "keyup", "pointerdown", "pointerup", "click"]) {
      host.addEventListener(event, e => e.stopPropagation());
    }
    document.body.append(host);
    refresh();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
}
