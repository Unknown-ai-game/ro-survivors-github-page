const SPEEDS = [1, 2, 3];
const COMPACT_KEY = "ro-survivors:battle-compact-drops";

export function nextBattleSpeed(speed) {
  return SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
}

// Reuse the current offer, including rerolls, and leave incompatible chest
// replacements and special choices in the player's hands.
export function resolveBattleAutoChoice(game, kind, adapters) {
  if (game.state !== "levelup") return false;
  if (kind === "autoPick" && game.autoPick && game.pendingLevelUps > 0 && game.hand?.level?.length) {
    const choice = adapters.pickLevel(game, game.hand.level);
    adapters.closePicker();
    game.choose(choice);
    return true;
  }
  if (kind === "autoChest" && game.autoChest && game.hand?.chest?.length) {
    const choices = game.hand.chest.filter(choice => {
      const current = game.runItems.slots.get(choice.slot);
      return !current || current.item === choice.item;
    });
    if (!choices.length) return false;
    const choice = adapters.pickChest(game, choices);
    adapters.closePicker();
    game.chooseChest(choice);
    return true;
  }
  return false;
}

export function canSimplifyBattleDrop(drop) {
  return ["gear", "card", "egg"].includes(drop.kind) && !drop.roll && !drop.result;
}

export function mountBattleControls({ game, enabled, text, getSpeed, setSpeed,
  pickLevel, pickChest, closePicker, checkpoint, dropName, toast,
  root = document.getElementById("battle-controls"), storage }) {
  if (!root || !enabled || game.endless || game.isStory || game.coop) return null;
  let compact = false, settingsStorage;
  try {
    settingsStorage = storage ?? globalThis.localStorage;
    compact = settingsStorage?.getItem(COMPACT_KEY) === "1";
  } catch { /* Session-only setting. */ }
  const labels = {
    compact: () => text("Botín simple", "Simple drops", "精簡掉落", "Drops simples", "ドロップ簡略"),
    autoPick: () => text("Auto habilidades", "Auto skills", "自動選卡", "Habilidades auto", "スキル自動"),
    autoChest: () => text("Auto cofres", "Auto chests", "自動寶箱", "Baús auto", "宝箱自動"),
    speed: () => text("Velocidad", "Battle speed", "戰鬥加速", "Velocidade", "戦闘速度"),
  };
  const hints = {
    compact: text("Omite la presentación del botín; conserva los premios.", "Show drops as brief notices; keep every reward.", "略過掉落展示，改用簡短提示；獎勵照常取得。", "Mostra drops em avisos curtos; mantém os prêmios.", "報酬をそのまま獲得し、表示を短い通知にします。"),
    autoPick: text("Prioriza las habilidades enfocadas; las demás se eligen al azar.", "Prefer focused skills; otherwise choose at random.", "優先選擇已標記的技能，其餘依原規則隨機選擇。", "Prioriza habilidades marcadas; senão escolhe ao acaso.", "指定したスキルを優先し、それ以外はランダムに選びます。"),
    autoChest: text("Elige premios compatibles; los reemplazos se eligen a mano.", "Choose compatible rewards; select replacements by hand.", "自動選擇相容獎勵；需要替換現有物品時仍手動選擇。", "Escolhe prêmios compatíveis; trocas são manuais.", "適合する報酬を自動選択し、装備交換は手動で選びます。"),
    speed: text("Cambiar 1× → 2× → 3× → 1×", "Cycle 1× → 2× → 3× → 1×", "點擊切換 1× → 2× → 3× → 1×", "Alternar 1× → 2× → 3× → 1×", "1× → 2× → 3× → 1× の順に切り替え"),
  };
  const buttons = new Map();
  root.replaceChildren();
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", text("Opciones de combate", "Battle controls", "戰鬥快捷設定", "Opções de combate", "戦闘設定"));
  for (const key of Object.keys(labels)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ro-btn battle-control";
    button.dataset.battleControl = key;
    button.title = hints[key];
    button.addEventListener("click", event => {
      event.stopPropagation();
      if (game.state === "over" || game.player.dead) return;
      if (key === "speed") setSpeed(nextBattleSpeed(getSpeed()));
      else if (key === "compact") {
        compact = !compact;
        try { settingsStorage?.setItem(COMPACT_KEY, compact ? "1" : "0"); } catch { /* Session-only setting. */ }
      } else {
        game[key] = !game[key];
        resolveBattleAutoChoice(game, key, { pickLevel, pickChest, closePicker });
      }
      checkpoint();
      update();
    });
    // Battle movement also listens on the page: keep control gestures local.
    for (const event of ["pointerdown", "pointerup", "dblclick"]) {
      button.addEventListener(event, e => e.stopPropagation());
    }
    button.addEventListener("keydown", event => {
      if ([" ", "Enter"].includes(event.key)) event.stopPropagation();
    });
    root.append(button);
    buttons.set(key, button);
  }
  let signature = "";
  function update() {
    root.hidden = game.state === "over";
    const state = [compact, game.autoPick, game.autoChest, getSpeed(), game.player.dead, labels.speed()];
    const next = JSON.stringify(state);
    if (signature === next) return;
    signature = next;
    const on = text("Sí", "On", "開", "Ligado", "オン");
    const off = text("No", "Off", "關", "Desligado", "オフ");
    for (const [key, button] of buttons) {
      const active = key === "compact" ? compact : key === "speed" ? getSpeed() > 1 : !!game[key];
      const suffix = key === "speed" ? ` ${getSpeed()}×` : `${text(": ", ": ", "：", ": ", "：")}${active ? on : off}`;
      button.textContent = labels[key]() + suffix;
      button.classList.toggle("active", active);
      button.disabled = game.player.dead;
      if (key !== "speed") button.setAttribute("aria-pressed", String(active));
    }
  }
  update();
  return {
    update,
    reveal(drop, done) {
      if (!compact || !canSimplifyBattleDrop(drop)) return false;
      toast(dropName(drop), drop.quality);
      drop.closed?.();
      done();
      return true;
    },
    destroy() { root.hidden = true; root.replaceChildren(); },
  };
}
