import assert from "node:assert/strict";

// Play through consecutive kills with the full Waxing Moon build. Only the
// opening cast is forced ready, subsequent casts use the normal game clock.
export async function verifySkillRefresh(page) {
  const hits = await page.evaluate(async () => {
    const t = window.__roTest;
    t.close();
    const hero = t.make("star_gladiator");
    hero.spec = 1;
    const ranks = {
      s1: 1, p0: 5, p1: 5, s1a1: 3, p2: 5, s1a2: 3, s2: 1, p3: 5, s2a1: 3,
      p4: 5, s1a3: 2, s2a2: 3, s2a3: 2, p5: 5, p6: 1, s2af: 1,
    };
    hero.talents = Object.fromEntries(Object.entries(ranks).map(([key, rank]) => ["star_gladiator.1." + key, rank]));
    t.io(hero);
    try {
      await t.start(t.st(hero.id), undefined, t.An, "prontera");
      const game = t.getWorld();
      await game.world3d.whenReady();
      game.state = "playing";
      game.spawn = () => {};
      game.walk = null;
      game.god = true;
      for (const weapon of game.weapons) weapon.destroy(game);
      game.weapons = [];
      game.slots = [];
      game.addWeapon("new_moon_kick");
      game.recomputeStats();
      game.stats.doubleChance = 0;
      const kick = game.weapons[0];
      kick.timer = 0;
      const kills = [];
      for (let i = 0; i < 3; i++) {
        const { x, y } = game.player;
        const enemy = game.spawnEnemy("poring", 1, false, { x: x + 80, y });
        enemy.hp = enemy.maxHp = 1;
        enemy.speedMult = 0;
        game.rebuildGrid();
        for (let tick = 0; tick < 200 && !enemy.dead; tick++) game.step(.05);
        if (!enemy.dead) throw Error("New Moon Kick did not kill target " + (i + 1));
        kills.push({ casts: kick.casts, time: game.time, remaining: kick.timer, full: kick.cdTotal });
      }
      return kills;
    } finally { t.close(); }
  });
  const [first, second, third] = hits;
  assert.deepEqual(hits.map(hit => hit.casts), [1, 2, 3]);
  assert.equal(first.remaining, 0, "Endless Fall must survive cooldown initialization");
  assert.ok(second.time - first.time <= .05, "The next target should be kicked on the next tick");
  assert.ok(second.full > 1 && second.remaining === second.full, "Only one reset per second");
  assert.equal(third.remaining, 0, "Endless Fall should trigger again after the normal cooldown");
  return hits;
}
