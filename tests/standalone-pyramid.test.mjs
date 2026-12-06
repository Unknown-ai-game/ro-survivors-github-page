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
  vm.runInContext("const methods={" + extract(main, "spawnEnemy(e,t,s=!0,n,o=!1){", "addRareBoss(){") + "};", context);
  vm.runInContext("function restoreBosses(e){" + extract(main, "for(const i of e.bosses){", "this.bosses.length&&") + "}", context);
  const pyramid = vm.runInContext("pyramid", context);
  const game = {
    script: stage === "pyramid" ? pyramid : { mobDmg: .75 }, mobDmg, t3Boss,
    enemies: [], bosses: [], bossBrains: new Map(),
    entityLayer: { addChild() {} }, bossBrain: () => ({}),
  };
  const spawn = vm.runInContext("methods.spawnEnemy", context);
  return { game, spawn: id => spawn.call(game, id, 1, false, { x: 20, y: 40 }),
    restore: bosses => context.restoreBosses.call(game, { bosses }) };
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
