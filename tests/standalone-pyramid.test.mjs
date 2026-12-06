import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../ro-survivors-frontend-2026-12-02/", import.meta.url);
const main = readFileSync(new URL("build/main-B5fPZH1M.js", root), "utf8");
const data = readFileSync(new URL("build/soul_linker-JI7_ZzFw.js", root), "utf8");
function extract(source, start, end) {
  assert.equal(source.split(start).length - 1, 1, `unique boundary: ${start}`);
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `following boundary: ${end}`);
  return source.slice(from, to);
}

// Use the shipped stage, monster definitions, spawn method and boss restore loop.
// Only the renderer/entity constructor is replaced by a small fixture.
function fixture({ stage = "pyramid", mobDmg = 1, t3Boss = false } = {}) {
  const definitions = {};
  const context = {
    Q: def => { definitions[def.id] = def; }, Xe: definitions,
    pyO: [],
    tb: 120, fr: 1e12, rM: 0, lM: 1, H: { music() {} }, d: text => text,
    um: class {
      constructor(def, x, y, multiplier) {
        Object.assign(this, { def, x, y, damage: def.damage, maxHp: def.hp * multiplier,
          hp: def.hp * multiplier, view: {} });
      }
    },
  };
  vm.createContext(context);
  for (const id of ["ghostring", "deviling", "osiris"]) {
    vm.runInContext(extract(data, `Q({id:"${id}"`, ");") + ");", context);
  }
  vm.runInContext("const Ep=" + extract(main, "Ep={", ",Mo=").slice(3) + ";", context);
  vm.runInContext("const pyramid=" + extract(data, ",pyramid:{", ",prt_castle:{").slice(9) + ";", context);
  vm.runInContext("const methods={" + [
    extract(main, "spawnEnemy(e,t,s=!0,n,o=!1){", "addRareBoss(){"),
    extract(main, "spawn(e){var c,u;", "spawnAnchors(){"),
    extract(main, "get mvpTimed(){", "get timeUp(){"),
    extract(main, "get timeUp(){", "secsToTimeUp(){"),
  ].join(",") + "};", context);
  vm.runInContext("function restoreBosses(e){" + extract(main, "for(const i of e.bosses){", "this.bosses.length&&") + "}", context);
  vm.runInContext("function restoreClock(e){" + extract(main, "this.mvpUntil=e.mvpUntil??-1", ",this.nextEliteAt=e.nextEliteAt") + ";}", context);
  vm.runInContext("function saveClock(){return{" + extract(main, "mvpUntil:this.mvpUntil,", "nextEliteAt:this.nextEliteAt") + "}}", context);
  const pyramid = vm.runInContext("pyramid", context);
  const game = {
    script: stage === "pyramid" ? pyramid : { mobDmg: .75 }, mobDmg, t3Boss,
    enemies: [], bosses: [], bossBrains: new Map(),
    entityLayer: { addChild() {} }, bossBrain: () => ({}),
    time: 0, waveTime: 0, hostLag: 0, nextBoss: 0, netLeft: null, mvpUntil: -1,
    nextHordeAt: Infinity, closeAt: -1, lullUntil: 0, spawnAcc: 0, mobHp: 1,
    difficulty: { count: 1 }, arenaSpot: () => ({ x: 20, y: 40 }),
    spawnPoint: () => ({ x: 20, y: 40 }),
    events: { onBosses() {}, onAnnounce() {} },
    clearMobs() { this.bossArena = true; },
  };
  // Keep normal wave work inert in this renderer-free scheduling fixture.
  game.script = { ...game.script, waves: [{ from: 0, to: Infinity, pool: [], perSecond: 0, maxAlive: 300 }] };
  const spawn = vm.runInContext("methods.spawnEnemy", context);
  game.spawnEnemy = spawn;
  Object.defineProperty(game, "mvpTimed", vm.runInContext("Object.getOwnPropertyDescriptor(methods,'mvpTimed')", context));
  const scheduledSpawn = vm.runInContext("methods.spawn", context);
  const timeUp = vm.runInContext("Object.getOwnPropertyDescriptor(methods,'timeUp').get", context);
  return { game, spawn: id => spawn.call(game, id, 1, false, { x: 20, y: 40 }),
    restore: bosses => context.restoreBosses.call(game, { bosses }),
    spawnScheduled: () => scheduledSpawn.call(game, .05), deadline: () => timeUp.call(game),
    restoreClock: snapshot => context.restoreClock.call(game, snapshot),
    saveClock: () => context.saveClock.call(game) };
}

for (const t3Boss of [false, true]) {
  test(`pyramid bosses retain damage, health and position after resume (boss upgrade: ${t3Boss})`, () => {
    for (const mobDmg of [.66, 1, 1.35]) {
      const fresh = fixture({ mobDmg, t3Boss });
      const bosses = ["ghostring", "deviling", "osiris"].map(id => {
        const boss = fresh.spawn(id);
        return { id, x: boss.x, y: boss.y, hp: Math.round(boss.maxHp * .43), maxHp: boss.maxHp, damage: boss.damage };
      });
      const resumed = fixture({ mobDmg, t3Boss });
      // Damage is derived from the current stage, never trusted from the save.
      resumed.restore(bosses.map(({ damage, ...boss }) => boss));
      assert.equal(resumed.game.bosses.length, bosses.length);
      resumed.game.bosses.forEach((boss, i) => {
        const saved = bosses[i];
        for (const key of ["damage", "hp", "maxHp", "x", "y"]) {
          assert.equal(boss[key], saved[key], `${saved.id}, damage multiplier ${mobDmg}, ${key}`);
        }
      });
    }
  });
}

test("pyramid damage overrides do not apply to reused bosses in other stages", () => {
  const pyramid = fixture(), ordinary = fixture({ stage: "payon" });
  assert.equal(pyramid.spawn("ghostring").damage, 54);
  assert.equal(pyramid.spawn("deviling").damage, 54);
  const bosses = ["ghostring", "deviling", "osiris"].map(id => {
    const boss = ordinary.spawn(id);
    return { id, x: boss.x, y: boss.y, hp: boss.hp, maxHp: boss.maxHp, damage: boss.damage };
  });
  assert.deepEqual(bosses.map(boss => boss.damage), [18, 27, 75]);
  const resumed = fixture({ stage: "payon" });
  resumed.restore(bosses);
  assert.deepEqual(resumed.game.bosses.map(boss => boss.damage), bosses.map(boss => boss.damage));
});

test("scheduled Osiris has three minutes, including a delayed host clock", () => {
  for (const hostLag of [0, 30]) {
    const f = fixture();
    f.game.time = 540 + hostLag;
    f.game.hostLag = hostLag;
    f.game.nextBoss = 2;
    f.spawnScheduled();
    assert.equal(f.game.bosses[0].def.id, "osiris");
    assert.equal(f.deadline(), 720 + hostLag);
    assert.equal(f.deadline() - f.game.time, 180);
  }
});

test("mini-bosses do not shorten the stage clock and ordinary MVPs retain two minutes", () => {
  const mini = fixture();
  mini.game.time = 180;
  mini.spawnScheduled();
  assert.equal(mini.game.bosses[0].def.id, "ghostring");
  assert.equal(mini.game.mvpUntil, -1);
  assert.equal(mini.deadline(), 720);
  const ordinary = fixture({ stage: "payon" });
  ordinary.game.script.bosses = [{ id: "osiris", t: 840 }];
  ordinary.game.script.runLength = 1020;
  ordinary.game.time = 840;
  ordinary.spawnScheduled();
  assert.equal(ordinary.deadline(), 960);
});

test("MVP arena fights remain untimed even with a stage-specific duration", () => {
  const f = fixture();
  f.game.script.arena = {};
  f.game.time = 540;
  f.game.nextBoss = 2;
  f.spawnScheduled();
  assert.ok(f.deadline() > 1e9);
});

test("old two-minute pyramid saves gain one minute once and retain any spawn delay", () => {
  for (const deadline of [660, 690]) {
    const f = fixture();
    f.restoreClock({ mvpUntil: deadline });
    assert.equal(f.deadline(), deadline + 60);
    for (let i = 0; i < 3; i++) {
      const snapshot = f.saveClock();
      assert.equal(snapshot.mvpTime, 180);
      f.restoreClock(snapshot);
      assert.equal(f.deadline(), deadline + 60, "resuming a migrated save must not extend its timer again");
    }
  }
});

test("clock migration preserves pre-MVP runs, untimed arenas and other stages", () => {
  for (const mvpUntil of [-1, 1e12]) {
    const f = fixture();
    f.restoreClock({ mvpUntil });
    assert.equal(f.game.mvpUntil, mvpUntil);
  }
  const ordinary = fixture({ stage: "payon" });
  ordinary.restoreClock({ mvpUntil: 660 });
  assert.equal(ordinary.deadline(), 660);
  assert.equal(ordinary.saveClock().mvpTime, undefined);
});
