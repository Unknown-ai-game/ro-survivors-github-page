import assert from "node:assert/strict";
import test from "node:test";
import { abyssBattle, FLOOR_BREAK, FLOOR_SECS } from "../ro-survivors-frontend-2026-12-02/standalone-abyss-raid.js";
import { ABYSS_BOSS_HIT, ABYSS_FLOORS, ABYSS_LEVELS, ABYSS_STAGE } from "../ro-survivors-frontend-2026-12-02/standalone-abyss-lake.js";
import { ABBEY_FLOORS, ABBEY_GATE, ABBEY_STAGE } from "../ro-survivors-frontend-2026-12-02/standalone-nameless-abbey.js";
import { keepPyramidPlayerOnSide } from "../ro-survivors-frontend-2026-12-02/standalone-pyramid.js";
import { RAID_LEVELS, ABBEY_RAID, ABYSS_RAID, DARK_LORD_RAID, PARTY_STAGES, isRaidStage, partyOverTrip, partyRoomLimit, raidTrip, validatePartyTrip } from "../ro-survivors-frontend-2026-12-02/standalone-party-protocol.js";

// The parts of the engine that a raid run touches, without the renderer.
class Engine {
  constructor({ me = 0, mates = [], replica = false, script = ABYSS_STAGE } = {}) {
    Object.assign(this, { time: 0, state: "playing", nextBoss: 0, mvpUntil: -1, mobDmg: 1, hp: 100, stats: { maxHp: 100 },
      script, charExp: {}, player: { x: 0, y: 0 }, enemies: [], bosses: [], pickups: [], buffs: new Map(), log: [], hurt: [],
      events: { onAnnounce: text => this.log.push(text) } });
    if (mates.length || replica) this.coop = { me, replica, started: true,
      mates: new Map(mates.map(id => [id, { hp: 1, avatar: { name: "隊友" + id, player: {} } }])) };
  }
  recomputeStats() {}
  // Like the game, which assigns the damage of the run here after prepareRaid.
  setDifficulty(diff) { this.difficulty = { ...diff }; this.mobDmg = diff.damage; }
  step(dt) { this.time += dt; this.coop?.replica || this.spawn(dt); }
  get waveTime() { return this.time; }
  get timeUp() { return this.mvpUntil >= 0 ? this.mvpUntil : this.script.runLength; }
  takeHost() { this.hostLag = 50; }
  spawn() {
    const next = this.script.bosses[this.nextBoss];
    if (next && this.time >= next.t) { this.nextBoss++; this.addBoss(next.id); }
  }
  addBoss(id) {
    const boss = { def: { id, name: id, boss: "mini" }, hp: 1000, maxHp: 1000, damage: 100, setState() {} };
    this.bosses.push(boss); this.enemies.push(boss);
    return boss;
  }
  kill(boss) { boss.dead = true; this.bosses = this.bosses.filter(b => b !== boss); }
  hit(enemy, amount, source) { enemy.hp -= this.raid.damage(this.raid.outgoing(amount), this.raid.me, source, enemy); }
  netHit(enemy, amount) { this.hit(enemy, amount); }
  netKilled(enemy) { this.kill(enemy); }
  takeDealt() { return 0; }
  hurtPlayer(amount) { this.hurt.push(amount); }
  fadeMobs() { this.log.push("fade"); }
  vacuum() { this.log.push("vacuum"); }
  vanishEnemy(enemy) { enemy.removed = true; }
  buffValue(key) { return this.buffs.get(key) ?? 0; }
  addBuff(key, value) { this.buffs.set(key, value); }
}
// Steps into the portal of a floor, when its stage has one.
function takeGate({ game, raid, advance }) {
  if (!raid.gate) return advance(FLOOR_BREAK + .1);
  Object.assign(game.player, { x: raid.gate.x, y: raid.gate.y });
  advance(raid.gate.leave + .1);
}
const Battle = abyssBattle(Engine, () => ({ cell: 32 }));
function run(options, tanks = [], choice) {
  const game = new Battle(options);
  game.prepareRaid("knight", tanks);
  game.setDifficulty(raidTrip(ABYSS_RAID, choice).diff);
  return { game, raid: game.raid, advance: seconds => { for (let i = 0; i < Math.round(seconds * 20); i++) game.step(.05); } };
}

test("the large expeditions take one to five players, outside the regular pickers", () => {
  for (const stage of [DARK_LORD_RAID, ABYSS_RAID, ABBEY_RAID]) {
    assert.ok(isRaidStage(stage));
    assert.equal(PARTY_STAGES.includes(stage), false);
    assert.equal(partyRoomLimit({ trip: { stage } }), 5);
    assert.deepEqual(validatePartyTrip(raidTrip(stage)), raidTrip(stage));
    for (const diff of [{ pace: 4 }, { raid: 4 }, { raid: "1" }, { easy: 1 }, { hp: .5 }, { bossUp: 1 }])
      assert.equal(validatePartyTrip({ stage, diff: { ...raidTrip(stage).diff, ...diff } }), null);
  }
  // An older battle service reports no seats, so the destination still decides.
  assert.equal(partyRoomLimit({ trip: { stage: "gl_prison1" } }), 3);
  assert.equal(partyRoomLimit({ trip: { stage: "gl_prison1" }, seats: 5 }), 5);
  const four = { trip: { stage: "gl_prison1" }, seats: 5, members: [1, 2, 3, 4] };
  assert.equal(partyOverTrip(four), true);
  assert.equal(partyOverTrip(four, raidTrip(ABYSS_RAID)), false);
  assert.equal(partyOverTrip({ ...four, members: [1, 2, 3] }), false);
  assert.equal(partyOverTrip({ ...four, mode: "pvp" }), false);
  // Only the ones with floors let the leader choose. The Dark Lord trial stays as it is.
  for (const stage of [ABYSS_RAID, ABBEY_RAID]) for (const pace of [1, 2, 3]) for (const raid of [0, 1, 2, 3]) for (const bank of [undefined, 0, 1]) {
    const trip = raidTrip(stage, { pace, raid, bank });
    assert.deepEqual([trip.diff.pace, trip.diff.raid, trip.diff.bank], [pace, raid, bank]);
    assert.deepEqual(validatePartyTrip(trip), trip);
  }
  assert.ok(!("bank" in raidTrip(ABYSS_RAID).diff), "legacy immediate trips keep their original shape");
  for (const bank of [-1, 2, true, "1", null])
    assert.equal(validatePartyTrip({ stage: ABYSS_RAID, diff: { ...raidTrip(ABYSS_RAID).diff, bank } }), null);
  assert.equal(validatePartyTrip({ stage: DARK_LORD_RAID, diff: { ...raidTrip(DARK_LORD_RAID).diff, bank: 1 } }), null);
  assert.deepEqual(RAID_LEVELS, ABYSS_LEVELS.map((_, raid) => raid));
  assert.equal(validatePartyTrip({ stage: DARK_LORD_RAID, diff: { ...raidTrip(DARK_LORD_RAID).diff, pace: 2 } }), null);
  assert.equal(validatePartyTrip({ stage: DARK_LORD_RAID, diff: { ...raidTrip(DARK_LORD_RAID).diff, raid: 1 } }), null);
});

test("each level has one strength for any party, from five players up", () => {
  const [easy, standard, hard, nightmare] = ABYSS_LEVELS;
  for (const mates of [[], [2], [2, 3, 4, 5]]) assert.equal(run({ me: 1, mates }).raid.scale, standard);
  // The ordinary table for three players: x2.75 monsters of x2.25 HP, x4 boss HP.
  // The same share per head for five is what the notes on each level compare with.
  const five = { mobs: 2.75 * 2.25 / 3 * 5, boss: 4 / 3 * 5 };
  for (const [level, times] of [[easy, 1.2], [standard, 2], [hard, 2.8], [nightmare, 4]]) {
    assert.ok(Math.abs(level.count * level.hp / five.mobs / times - 1) < .02, level.name);
    assert.ok(Math.abs(level.boss / five.boss / times - 1) < .02, level.name);
  }
  for (const key of ["hp", "boss", "damage", "loot"]) assert.ok(easy[key] < standard[key] && standard[key] < hard[key] && hard[key] < nightmare[key], key);
  assert.deepEqual(ABYSS_LEVELS.map(level => !!level.blink), [false, false, false, true]);
  assert.deepEqual(ABYSS_STAGE.bossDmg, Object.fromEntries(ABYSS_STAGE.bosses.map(({ id }) => [id, ABYSS_BOSS_HIT])));
  ABYSS_LEVELS.forEach((level, raid) => {
    const { game } = run({}, [], { raid });
    assert.deepEqual([game.raid.scale, game.raid.loot, game.mobDmg], [level, level.loot, level.damage]);
  });
});

test("both floor raids use the same Base EXP bonuses in solo and party runs", () => {
  for (const script of [ABYSS_STAGE, ABBEY_STAGE]) {
    for (const [raid, multiplier] of [1.5, 2, 2.5, 3].entries()) {
      for (const replica of [false, true]) {
        const { game } = run({ script, replica, mates: replica ? [2] : [] }, [], { raid });
        assert.equal(game.charExp.raidBaseMult, multiplier);
        assert.equal(game.raid.scale.count, 2.5);
      }
    }
  }
});

test("the threat rings show how close each member is to pulling the boss", () => {
  let shown;
  const Shown = abyssBattle(Engine, () => ({ cell: 32, status() {}, standings: rows => { shown = rows; } }));
  const start = options => {
    const game = new Shown(options);
    game.prepareRaid("knight", []);
    game.setDifficulty(raidTrip(ABYSS_RAID).diff);
    return game;
  };
  const read = raid => { raid.render(); return shown.map(({ id, share, kind }) => [id, share, kind]); };
  const game = start({ me: 1, mates: [2, 3] }), { raid } = game;
  assert.deepEqual(read(raid), [], "nothing before a boss");
  game.addBoss("acidus");
  raid.select();
  assert.deepEqual(read(raid), [[1, 100, "target"], [2, 0, "safe"], [3, 0, "safe"]]);
  for (const [id, amount] of [[1, 799], [2, 1000], [3, 800]]) raid.add(id, amount);
  raid.select();
  assert.deepEqual(read(raid), [[1, 79, "safe"], [2, 100, "target"], [3, 80, "near"]]);
  // A taunt holds the boss even when somebody else passes it meanwhile.
  raid.provoke(1);
  raid.add(2, 1000);
  raid.select();
  assert.deepEqual(read(raid), [[1, 100, "target"], [2, 100, "near"], [3, 79, "safe"]]);
  // Teammates see the same from the host's frame.
  const other = start({ me: 2, mates: [1, 3], replica: true });
  other.addBoss("acidus");
  other.raid.sync(raid.frame());
  assert.deepEqual(read(other.raid), [[2, 100, "near"], [1, 100, "target"], [3, 79, "safe"]]);
  game.coop.mates.get(3).hp = 0;
  assert.deepEqual(read(raid).map(row => row[0]), [1, 2], "the fallen lose their ring");
  const solo = start({});
  solo.addBoss("acidus");
  solo.raid.select();
  assert.deepEqual(read(solo.raid), []);
});

for (const [name, script, floors] of [["Abyss Lake", ABYSS_STAGE, ABYSS_FLOORS], ["the abbey", ABBEY_STAGE, ABBEY_FLOORS]])
test("in " + name + " each floor is three minutes of monsters, one boss and a way to the next one", () => {
  assert.equal(script.mvpTime, 300);
  const { game, raid, advance } = run({ script });
  for (let floor = 0; floor < 3; floor++) {
    assert.equal(raid.state.floor, floor);
    assert.ok(Math.abs(game.waveTime - floor * FLOOR_SECS) < .3);
    advance(FLOOR_SECS - .2);
    assert.equal(game.bosses.length, 0);
    assert.ok(game.timeUp > game.time);
    advance(.4);
    assert.equal(game.bosses[0].def.id, script.bosses[floor].id);
    assert.ok(Math.abs(game.mvpUntil - game.time - script.mvpTime) < .4);
    advance(20);
    assert.ok(game.waveTime < (floor + 1) * FLOOR_SECS, "a long boss fight does not raise the monsters");
    const loot = { x: 1, y: 1 };
    game.pickups = [loot];
    game.kill(game.bosses[0]);
    advance(.05);
    if (floor === 2) break;
    assert.deepEqual(game.log.slice(-3, -1), ["fade", "vacuum"]);
    assert.equal(game.mvpUntil, -1);
    const before = raid.gate ? raid.gate.leave : FLOOR_BREAK;
    assert.equal(!!raid.gate, script === ABBEY_STAGE, "the Abyss Lake still moves everyone by itself");
    if (raid.gate) {
      advance(30);
      assert.deepEqual([raid.state.floor, raid.state.moveAt], [floor, 0], "the abbey waits for somebody at the portal");
      assert.equal(game.bosses.length, 0);
      Object.assign(game.player, { x: raid.gate.x, y: raid.gate.y });
      advance(.05);
    }
    advance(before - .2);
    assert.equal(raid.state.floor, floor);
    advance(.4);
    assert.deepEqual([raid.state.moveAt, raid.state.gateAt], [0, 0]);
    const { start } = floors[floor + 1];
    assert.deepEqual([game.player.x / 32, game.player.y / 32], [start[0] + .5, start[1] + .5]);
    assert.ok(Math.abs(loot.x - game.player.x) < 60 && loot.y === game.player.y, "loot in flight comes along");
  }
  advance(30);
  assert.equal(raid.state.floor, 2);
  assert.equal(raid.state.moveAt, 0, "the last boss ends the run instead");
});

test("Beelzebub's swarm leaves pools that burn a share of max HP and never stack", () => {
  const { game, raid, advance } = run({ script: ABBEY_STAGE });
  const rules = ABBEY_STAGE.raidPools;
  for (let floor = 0; floor < 2; floor++) {
    advance(FLOOR_SECS + .1);
    advance(20);
    assert.equal(raid.pools.length, 0, "only Beelzebub carries the swarm");
    game.kill(game.bosses[0]);
    advance(.1);
    takeGate({ game, raid, advance });
  }
  advance(FLOOR_SECS - raid.floorTime + .1);
  const boss = game.bosses[0];
  assert.equal(boss.def.id, rules.boss);
  advance(rules.first + .2);
  assert.equal(raid.state.marked, 1);
  assert.equal(raid.pools.length, 0, "the fuse gives time to move");
  game.player.x = 1000;
  game.hurt = [];
  advance(rules.fuse + .1);
  assert.deepEqual(raid.pools.map(({ x, y }) => [x, y]), [[1000, game.player.y]], "set down where the fuse ended");
  advance(2);
  assert.ok(game.hurt.length >= 4 && game.hurt.every(amount => amount === 5));
  assert.equal(game.buffValue("slow"), rules.slow);
  raid.pools.push({ ...raid.pools[0], id: 99 });
  game.hurt = [];
  advance(2);
  assert.ok(game.hurt.length <= 5, "two pools on one spot burn like one");
  game.player.x = 5000;
  game.hurt = [];
  advance(1);
  assert.deepEqual(game.hurt, []);
  advance(rules.every * (rules.max + 3));
  assert.equal(raid.pools.length, rules.max);
  boss.hp = boss.maxHp * .3;
  advance(rules.every);
  const marked = raid.state.nextMark;
  advance(marked - raid.state.time + .1);
  assert.ok(Math.abs(raid.state.nextMark - marked - rules.fast) < .2, "faster below 35%");

  const mate = run({ me: 2, mates: [0], replica: true, script: ABBEY_STAGE });
  mate.raid.state.floor = 2;
  mate.raid.floor = 2;
  mate.game.player.x = raid.pools[0].x;
  mate.game.player.y = raid.pools[0].y;
  mate.raid.sync(JSON.parse(JSON.stringify(raid.frame())));
  assert.deepEqual(mate.raid.pools, raid.pools);
  mate.advance(.1);
  assert.deepEqual(mate.game.hurt, [5], "a teammate's screen burns its own hero");

  game.kill(boss);
  advance(.1);
  assert.deepEqual(raid.pools, []);
});

test("the shield takes 4% of the boss HP, stuns when broken and hits everyone when it is not", () => {
  const { game, raid, advance } = run();
  advance(FLOOR_SECS + .1);
  const boss = game.bosses[0];
  advance(25);
  assert.equal(raid.state.shield, 40);
  assert.ok(boss.busyUntil > game.time);
  const mob = { hp: 100 };
  game.hit(mob, 30);
  assert.deepEqual([mob.hp, raid.state.shield], [70, 40], "monsters never touch the shield");
  game.hit(boss, 100);
  assert.deepEqual([boss.hp, raid.state.shield], [940, 0]);
  assert.ok(raid.state.stun > raid.state.time + 4.9);
  advance(45.1);
  assert.equal(raid.state.shield, 40);
  advance(10);
  assert.equal(raid.state.shield, 0);
  assert.deepEqual(game.hurt, [260]);
});

test("the host counts a teammate's reported hits once, under that teammate", () => {
  const { game, raid, advance } = run({ me: 1, mates: [2, 3] }, [1, 2]);
  advance(FLOOR_SECS + .1);
  const boss = game.bosses[0];
  game.netHit(boss, 100, 2);
  assert.equal(boss.hp, 900, "the tank stance was already applied on the sender's screen");
  assert.equal(raid.threat.get(2), 500);
  game.hit(boss, 100);
  assert.deepEqual([boss.hp, raid.threat.get(1)], [820, 400]);
  raid.state.shield = 40;
  game.netKilled(boss, 3);
  assert.equal(boss.dead, undefined, "a shielded boss cannot have fallen elsewhere");
  raid.state.shield = 0;
  game.netKilled(boss, 3);
  assert.equal(boss.dead, true);
});

test("the abbey is lost when nobody takes the portal in time", () => {
  const { game, raid, advance } = run({ script: ABBEY_STAGE });
  const over = [];
  game.events.onGameOver = win => over.push(win);
  advance(FLOOR_SECS + .1);
  game.kill(game.bosses[0]);
  advance(.1);
  assert.match(game.log.at(-1), new RegExp(String(ABBEY_GATE.secs)));
  assert.ok(Math.abs(game.timeUp - game.time - ABBEY_GATE.secs) < .2, "the clock of the run shows the same time");
  advance(ABBEY_GATE.secs - ABBEY_GATE.warn - 1);
  const said = game.log.length;
  advance(2);
  assert.equal(game.log.length, said + 1, "one warning near the end");
  advance(ABBEY_GATE.warn - 3);
  assert.deepEqual([game.state, raid.missedGate], ["playing", true]);
  advance(3);
  assert.deepEqual([game.state, over, raid.state.floor], ["over", [false], 0]);

  // Arriving at the last moment counts, and walking out again does not stop it.
  const late = run({ script: ABBEY_STAGE });
  late.game.events.onGameOver = () => assert.fail("somebody was there");
  late.advance(FLOOR_SECS + .1);
  late.game.kill(late.game.bosses[0]);
  late.advance(ABBEY_GATE.secs - .2);
  Object.assign(late.game.player, { x: late.raid.gate.x, y: late.raid.gate.y });
  late.advance(.1);
  assert.equal(late.raid.missedGate, false);
  late.game.player.x = 0;
  late.advance(ABBEY_GATE.leave + .1);
  assert.equal(late.raid.state.floor, 1);
});

test("one living teammate at the portal takes the whole party down", () => {
  const host = run({ me: 1, mates: [2, 3], script: ABBEY_STAGE });
  const mate = run({ me: 2, mates: [1, 3], replica: true, script: ABBEY_STAGE });
  host.advance(FLOOR_SECS + .1);
  host.game.kill(host.game.bosses[0]);
  host.advance(1);
  mate.game.nextBoss = 1;
  mate.raid.sync(JSON.parse(JSON.stringify(host.raid.frame())));
  assert.equal(mate.raid.state.gateAt, host.raid.state.gateAt);
  assert.ok(mate.game.log.some(text => text.includes(String(ABBEY_GATE.secs))), "everyone hears about the portal");
  const { x, y } = host.raid.gate, fallen = host.game.coop.mates.get(3), walker = host.game.coop.mates.get(2);
  Object.assign(fallen.avatar, { x, y });
  fallen.hp = 0;
  host.advance(1);
  assert.equal(host.raid.state.moveAt, 0, "the fallen do not open it");
  Object.assign(walker.avatar, { x, y });
  host.advance(.1);
  assert.ok(host.raid.state.moveAt > 0);
  host.advance(ABBEY_GATE.leave);
  mate.raid.sync(JSON.parse(JSON.stringify(host.raid.frame())));
  assert.deepEqual([host.raid.floor, mate.raid.floor], [1, 1]);
  // Every screen can name the reason when the host ends the run.
  const lost = run({ me: 1, mates: [2], script: ABBEY_STAGE }), told = run({ me: 2, mates: [1], replica: true, script: ABBEY_STAGE });
  lost.advance(FLOOR_SECS + .1);
  lost.game.kill(lost.game.bosses[0]);
  lost.advance(ABBEY_GATE.secs - 1);
  told.raid.sync(JSON.parse(JSON.stringify(lost.raid.frame())));
  assert.equal(told.raid.missedGate, true);
  // A new host carries on with the same deadline.
  const heir = run({ me: 2, mates: [1], replica: true, script: ABBEY_STAGE });
  const leader = run({ me: 1, mates: [2], script: ABBEY_STAGE });
  leader.advance(FLOOR_SECS + .1);
  leader.game.kill(leader.game.bosses[0]);
  leader.advance(40);
  heir.game.nextBoss = 1;
  heir.raid.sync(JSON.parse(JSON.stringify(leader.raid.frame())));
  heir.game.coop.replica = false;
  heir.game.takeHost();
  const over = [];
  heir.game.events.onGameOver = win => over.push(win);
  heir.advance(ABBEY_GATE.secs - 41);
  assert.deepEqual(over, []);
  heir.advance(2);
  assert.deepEqual(over, [false]);
});

test("teammates follow the host to the next floor and stand apart", () => {
  const host = run({ me: 1, mates: [2, 3] }), mate = run({ me: 2, mates: [1, 3], replica: true });
  host.advance(FLOOR_SECS + .1);
  host.game.kill(host.game.bosses[0]);
  host.advance(1);
  mate.raid.sync(host.raid.frame());
  assert.deepEqual(mate.game.log.slice(0, 2), ["fade", "vacuum"]);
  mate.game.mvpUntil = 99;
  host.advance(FLOOR_BREAK);
  mate.raid.sync(host.raid.frame());
  assert.equal(mate.raid.floor, 1);
  assert.equal(mate.game.mvpUntil, -1);
  const gap = Math.hypot(host.game.player.x - mate.game.player.x, host.game.player.y - mate.game.player.y);
  assert.ok(gap > 32 && gap < 150);
  const { player } = mate.game, stale = { ...host.raid.frame(), floor: 9 };
  mate.raid.sync(stale);
  assert.equal(mate.raid.floor, 1);
  assert.equal(player.x, mate.game.player.x);
  // The next host carries on from the same clock.
  mate.game.nextBoss = 1;
  mate.game.coop.replica = false;
  mate.game.takeHost();
  assert.equal(mate.game.hostLag, 0);
  mate.advance(FLOOR_SECS);
  assert.equal(mate.game.bosses[0].def.id, "hydrolancer");
});

test("changing floors is the only jump the wall check lets through", () => {
  const walk = { walkable: () => true, lineClear: () => false, resolveSwept: (x, y) => [x, y] };
  const game = { script: ABYSS_STAGE, walk, player: { x: 900, y: 0 }, time: 5, arrivedAt: 5 };
  assert.equal(keepPyramidPlayerOnSide(game, 0, 0), false);
  game.time = 5.05;
  assert.equal(keepPyramidPlayerOnSide(game, 0, 0), true);
  assert.equal(game.player.x, 0);
});

// A stage that uses everything a floor can change: an opening without a boss, four
// rooms in the order the leader likes, and a last floor that is only its boss.
const ROUTE_STAGE = {
  ...ABYSS_STAGE,
  bosses: ["dolor", "maero", "despero", "odium", "thanatos"].map(id => ({ t: 0, id })),
  raidRoute: { choose: [1, 2, 3, 4], last: 5, secs: 30, leave: 3, radius: 2 },
  raidFloors: [
    { title: "0", start: [10, 10], secs: 90, boss: null },
    ...["dolor", "maero", "despero", "odium"].map((boss, i) => ({ title: String(i + 1), start: [110 + 100 * i, 10], secs: 60, bossSecs: 180, boss })),
    { title: "5", start: [600, 10], secs: 0, boss: "thanatos" },
  ].map(floor => ({ ...floor, gates: [[0, 50], [20, 50], [40, 50], [60, 50]] })),
};
const routeRun = (options = {}) => {
  const fight = run({ script: ROUTE_STAGE, ...options });
  const { game, raid } = fight;
  if (options.leader) game.standaloneParty = { room: { leader: options.leader,
    members: [options.me, ...options.mates].map(mid => ({ mid, online: true })) } };
  const place = id => id === raid.me ? game.player : game.coop.mates.get(id).avatar;
  return { ...fight, place,
    stand(floor, id = raid.me) { const { x, y } = raid.gates.find(gate => gate.floor === floor); Object.assign(place(id), { x, y }); },
    away(id = raid.me) { Object.assign(place(id), { x: -9999, y: -9999 }); },
    beat() { const [boss] = game.bosses; game.kill(boss); fight.advance(.05); return boss.def.id; } };
};
const wire = raid => JSON.parse(JSON.stringify(raid.frame()));
const orders = (left, done = []) => left.length ? left.flatMap(at => orders(left.filter(n => n !== at), [...done, at])) : [done];

test("the leader may take the rooms in any order, and the last floor always comes last", () => {
  const all = orders([1, 2, 3, 4]);
  assert.equal(all.length, 24);
  for (const order of all) {
    const { game, raid, advance, stand, beat } = routeRun(), met = [];
    advance(90.1);
    assert.equal(game.bosses.length, 0, "the opening has no boss");
    for (const [i, floor] of [...order, 5].entries()) {
      assert.deepEqual(raid.gates.map(gate => gate.floor), i < 4 ? [1, 2, 3, 4].filter(n => !order.slice(0, i).includes(n)) : [5]);
      assert.ok(raid.state.gateAt > 0);
      stand(floor);
      advance(3.1);
      assert.equal(raid.state.floor, floor);
      assert.deepEqual([raid.state.gateAt, raid.state.moveAt, raid.pick], [0, 0, 0]);
      const { start } = ROUTE_STAGE.raidFloors[floor];
      assert.deepEqual([game.player.x / 32, game.player.y / 32], [start[0] + .5, start[1] + .5]);
      // The strength of the monsters depends on how many floors came before, not on which.
      assert.ok(Math.abs(game.waveTime - (90 + 60 * i)) < .3, `${order}: ${game.waveTime}`);
      if (floor !== 5) { advance(59.5); assert.equal(game.bosses.length, 0); advance(.6); }
      assert.ok(Math.abs(game.mvpUntil - game.time - (floor === 5 ? 300 : 180)) < .4, "each floor has its own limit");
      assert.equal(game.nextBoss, i + 1);
      met.push(beat());
    }
    assert.deepEqual(met, [...order.map(n => ["dolor", "maero", "despero", "odium"][n - 1]), "thanatos"]);
    assert.equal(game.nextBoss, game.script.bosses.length, "the engine wins after this one");
    advance(40);
    assert.deepEqual([raid.state.floor, raid.state.gateAt], [5, 0]);
  }
  assert.deepEqual(ROUTE_STAGE.bosses.map(({ id, t }) => [id, t]), ["dolor", "maero", "despero", "odium", "thanatos"].map(id => [id, 0]), "the stage itself stays as it was");
});

test("only the leader picks, and stepping out or changing portals starts the wait over", () => {
  const { game, raid, advance, stand, away } = routeRun({ me: 1, mates: [2, 3], leader: 2 });
  for (const id of [1, 2, 3]) away(id);
  advance(90.1);
  stand(1, 1);
  stand(1, 3);
  advance(5);
  assert.deepEqual([raid.pick, raid.state.moveAt, raid.state.floor], [0, 0, 0], "the others do not count");
  stand(3, 2);
  advance(2);
  assert.equal(raid.pick, 3);
  away(2);
  advance(.1);
  assert.deepEqual([raid.pick, raid.state.moveAt], [0, 0]);
  stand(3, 2);
  advance(2);
  stand(4, 2);
  advance(2);
  assert.deepEqual([raid.pick, raid.state.floor], [4, 0]);
  advance(1.1);
  assert.equal(raid.state.floor, 4);
  assert.equal(game.log.filter(text => text.startsWith("3 秒後")).length, 3, "every pick is announced");
});

test("anyone alive can pick while the leader is down, and the next one online when the leader is gone", () => {
  const fallen = routeRun({ me: 1, mates: [2, 3], leader: 2 });
  for (const id of [1, 2, 3]) fallen.away(id);
  fallen.advance(90.1);
  fallen.game.coop.mates.get(2).hp = 0;
  assert.equal(fallen.raid.decider, null);
  fallen.stand(2, 3);
  fallen.advance(1);
  fallen.stand(1, 1);
  fallen.advance(2.1);
  assert.equal(fallen.raid.state.floor, 2, "the first pick holds while somebody stands there");

  const gone = routeRun({ me: 1, mates: [2, 3], leader: 2 });
  gone.game.standaloneParty.room.members[1].online = false;
  assert.equal(gone.raid.decider, 1);
});

test("nobody choosing takes the first room left, and never loses the run", () => {
  const { game, raid, advance, away, beat } = routeRun();
  game.events.onGameOver = () => assert.fail("waiting is no defeat");
  away();
  advance(90.1);
  assert.ok(Math.abs(game.timeUp - game.time - 30) < .2);
  advance(28);
  assert.deepEqual([raid.state.floor, raid.missedGate], [0, false]);
  for (const floor of [1, 2, 3, 4]) {
    advance(3);
    assert.equal(raid.state.floor, floor);
    away();
    advance(60);
    beat();
    advance(28);
  }
  advance(3);
  assert.equal(raid.state.floor, 5);
});

test("teammates, late arrivals and the next host all follow the route of the host", () => {
  const host = routeRun({ me: 1, mates: [2], leader: 1 });
  const mate = routeRun({ me: 2, mates: [1], leader: 1, replica: true });
  host.away();
  host.advance(90.1);
  mate.raid.sync(wire(host.raid));
  assert.deepEqual(mate.raid.gates.map(gate => gate.floor), [1, 2, 3, 4]);
  host.stand(4);
  host.advance(1);
  mate.raid.sync(wire(host.raid));
  assert.equal(mate.raid.pick, 4);
  mate.advance(.05);
  assert.ok(mate.game.log.some(text => text === "3 秒後全隊前往4"));
  host.advance(2.1);
  host.advance(60.1);
  host.beat();
  host.stand(2);
  host.advance(3.1);
  // This one missed the whole fourth room.
  mate.raid.sync(wire(host.raid));
  assert.deepEqual([mate.raid.visited, mate.raid.floor], [[0, 4, 2], 2]);
  assert.deepEqual(mate.game.script.bosses.map(({ id }) => id), ["odium", "maero", "dolor", "despero", "thanatos"]);
  // Broken routes are ignored whole.
  const before = JSON.stringify([mate.raid.visited, mate.raid.state]);
  for (const change of [{ path: undefined }, { path: [0, 4] }, { path: [0, 2, 2] }, { path: [4, 2] }, { path: [0, 9, 2] }, { pick: -1 }, { pick: "1" }, { pick: 6 }])
    mate.raid.sync({ ...wire(host.raid), time: host.raid.state.time + 9, ...change });
  assert.equal(JSON.stringify([mate.raid.visited, mate.raid.state]), before);
  // The host leaves in the middle of the room.
  mate.game.nextBoss = 1;
  mate.game.coop.replica = false;
  mate.game.takeHost();
  mate.advance(60.1);
  assert.equal(mate.game.bosses[0].def.id, "maero");
  mate.beat();
  assert.deepEqual(mate.raid.gates.map(gate => gate.floor), [1, 3]);
});

test("the Abyss Lake and the abbey send the same frame as before", () => {
  const keys = ["time", "target", "forced", "until", "shout", "barrier", "shield", "expires", "stun", "cast", "at", "victim", "hit", "attack",
    "struck", "hitAt", "floor", "floorAt", "moveAt", "gateAt", "nextMark", "marked", "markId", "markAt", "threat", "pools"];
  for (const script of [ABYSS_STAGE, ABBEY_STAGE]) assert.deepEqual(Object.keys(run({ script }).raid.frame()), keys);
});

test("the panel tells the leader to choose, the others to wait, and everyone where they go", () => {
  let line;
  const Shown = abyssBattle(Engine, () => ({ cell: 32, status: (_, label) => { line = label; } }));
  for (const [leader, waiting] of [[1, "走進傳送點，選擇下一層 "], [2, "等待隊長選擇下一層 "]]) {
    const game = new Shown({ me: 1, mates: [2], script: ROUTE_STAGE });
    game.prepareRaid("knight", []);
    game.setDifficulty(raidTrip(ABYSS_RAID).diff);
    game.standaloneParty = { room: { leader, members: [1, 2].map(mid => ({ mid, online: true })) } };
    const { raid } = game;
    game.step(.05);
    assert.ok(line.startsWith("傳送點開啟 "), line);
    for (const hero of [game.player, game.coop.mates.get(2).avatar]) Object.assign(hero, { x: -9999, y: -9999 });
    for (let i = 0; i < 1810; i++) game.step(.05);
    assert.ok(line.startsWith(waiting), line);
    Object.assign(leader === 1 ? game.player : game.coop.mates.get(2).avatar, raid.gates.map(({ x, y }) => ({ x, y }))[1]);
    game.step(.05);
    assert.ok(line.startsWith("前往2 "), line);
  }
});
