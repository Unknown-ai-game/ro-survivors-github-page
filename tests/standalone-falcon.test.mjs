import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  FALCON_TALENT, FALCON_LIFT, hasFalcon, falconRole, falconAway, markFalconAway,
  falconFlightPose, createFalconFlight,
} from "../ro-survivors-frontend-2026-12-02/standalone-falcon.js";
import { validateLook } from "../ro-survivors-frontend-2026-12-02/standalone-town-protocol.js";

const root = new URL("../ro-survivors-frontend-2026-12-02/", import.meta.url);
const assets = new URL("assets/", root);
const read = path => readFileSync(new URL(path, assets));
const json = path => JSON.parse(read(path));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const manifest = json("manifest.json");
const linker = readFileSync(new URL("build/soul_linker-JI7_ZzFw.js", root), "utf8");
const main = readFileSync(new URL("build/main-B5fPZH1M.js", root), "utf8");

test("the falcon part is the client's own sprite, covered by the import provenance", () => {
  assert.equal(manifest.characters.falcon, "parts/falcon/falcon.json");
  const provenance = json("parts/falcon/import-provenance.json");
  assert.equal(provenance.installer, "RAGNAROK_261002.exe");
  assert.deepEqual(provenance.sources.map(source => source.file).sort(),
    ["grf-content/data0/data/sprite/이팩트/매.act", "grf-content/data0/data/sprite/이팩트/매.spr"]);
  const shipped = readdirSync(new URL("parts/falcon/", assets)).filter(name => name !== "import-provenance.json")
    .map(name => "parts/falcon/" + name).sort();
  assert.deepEqual(provenance.outputs.map(output => output.file).sort(), shipped);
  for (const output of provenance.outputs) {
    const bytes = read(output.file);
    assert.equal(bytes.length, output.bytes, output.file);
    assert.equal(sha(bytes), output.sha256, output.file);
  }
});

test("the falcon part has a perched pose, the landing dives and the glide in eight directions", () => {
  const part = json(manifest.characters.falcon);
  assert.equal(part.palettes, 1);
  assert.deepEqual(Object.keys(part.actions).sort(), ["glide", "idle", "land"]);
  const { idle, land, glide } = part.actions;
  for (const action of [idle, land, glide]) assert.equal(action.dirs.length, 8);
  // One perched frame per direction, so it stays put whatever the body is doing.
  assert.ok(idle.dirs.every(seq => seq.length === 1));
  assert.ok(land.dirs.every(seq => seq.length === 8));
  assert.ok(glide.dirs.every(seq => seq.length === 1));
  for (const action of [idle, land, glide]) {
    for (const [frame] of action.dirs.flat()) assert.ok(part.frames[frame], `frame ${frame}`);
  }
  // The perched bird is the landed frame of the client's landing sequence.
  for (let dir = 0; dir < 8; dir++) assert.equal(idle.dirs[dir][0][0], land.dirs[dir][4][0]);
});

test("only Hunters who learned the Falcon tree's first talent carry a falcon", () => {
  assert.equal(FALCON_TALENT, "hunter.0.blitz");
  assert.equal(hasFalcon({ job: "hunter", talents: {} }), false);
  assert.equal(hasFalcon({ job: "hunter", talents: { [FALCON_TALENT]: 1 } }), true);
  assert.equal(hasFalcon({ job: "knight", talents: { [FALCON_TALENT]: 1 } }), false);
  assert.equal(hasFalcon(undefined), false);
});

test("the perched falcon is drawn behind the body when the left shoulder faces away", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(falconRole),
    ["falconFront", "falconFront", "falconFront", "falconFront", "falconFront", "falconBack", "falconBack", "falconBack"]);
  assert.equal(falconRole(13), "falconBack");
});

test("South Gate looks keep the falcon only for Hunters", () => {
  const jobs = new Set(["hunter", "knight"]);
  assert.deepEqual(validateLook({ job: "hunter", gender: "m", equip: { falcon: true } }, jobs, {}).equip, { falcon: true });
  assert.deepEqual(validateLook({ job: "knight", gender: "m", equip: { falcon: true } }, jobs, {}).equip, {});
  assert.deepEqual(validateLook({ job: "hunter", gender: "m", equip: { falcon: "../../x" } }, jobs, {}).equip, {});
});

test("a falcon flight goes out, dives on the target and lands back on the shoulder", () => {
  const plan = { from: { x: 0, y: 0 }, target: { x: 300, y: 0 }, home: { x: 40, y: 0 }, out: 150, stay: 420, back: 380, dives: 3 };
  assert.equal(falconFlightPose(0, plan).phase, "out");
  const arrive = falconFlightPose(150, plan);
  assert.equal(arrive.phase, "dive");
  assert.deepEqual([arrive.x, arrive.y], [300, 0]);
  // Each scheduled Blitz Beat hit (every 140 ms) meets the bottom of a dive.
  for (const hit of [150, 290, 430]) assert.ok(falconFlightPose(hit, plan).lift < 20, `hit at ${hit}`);
  assert.ok(falconFlightPose(220, plan).lift > 40);
  const landing = falconFlightPose(949, plan);
  assert.equal(landing.phase, "back");
  assert.ok(Math.abs(landing.x - 40) < 1 && Math.abs(landing.lift - FALCON_LIFT) < 1);
  assert.equal(falconFlightPose(950, plan), null);
});

test("the perched layer hides while a flight is out and returns when it lands", () => {
  class Sprite { constructor() { this.position = { set: (x, y) => { this.x = x; this.y = y; } }; this.scale = { set: s => { this.s = s; } };
    this.anchor = { copyFrom: a => { this.a = a; } }; } destroy() { this.destroyed = true; } }
  class Container {}
  const children = [];
  const part = json(manifest.characters.falcon);
  const sheet = { actions: part.actions, textures: part.frames.map((_, i) => ({ id: i, defaultAnchor: { x: .5, y: .5 } })) };
  const view = {};
  const game = { player: { x: 0, y: 0, sprite: view }, fxLayer: { addChild: child => children.push(child) },
    screenPos: (x, y, lift) => ({ x, y: y - lift }), pixelScale: () => 1 };
  const target = { x: 200, y: 50 };
  const fx = createFalconFlight(game, sheet, target, { Sprite, Container, dirOf: () => 6 }, { out: 100, stay: 100, back: 100 });
  assert.equal(children.length, 1);
  assert.equal(fx.update(16), false);
  assert.equal(falconAway(view), true);
  let steps = 0;
  while (!fx.update(16)) steps++;
  assert.ok(steps > 10 && steps < 30);
  assert.equal(children[0].destroyed, true);
  assert.equal(falconAway(view), false);
  // A flight dropped without finishing only hides the bird briefly.
  view.falconFlights = 1;
  markFalconAway(view, 1000);
  assert.equal(falconAway(view, 1100), true);
  assert.equal(falconAway(view, 1300), false);
  assert.equal(createFalconFlight(game, null, target, { Sprite, Container, dirOf: () => 0 }), null);
});

test("the game draws the falcon and flies it for every falcon skill", () => {
  assert.match(main, /import \{ hasFalcon as hasFalcon\$ \} from "\.\.\/standalone-falcon\.js";/);
  assert.match(main, /cart:\$E\.has\(a\.job\)\?EE\(a\.level\):void 0,falcon:hasFalcon\$\(a\)\|\|void 0\}/);
  assert.match(linker, /from "\.\.\/standalone-falcon\.js";/);
  assert.match(linker, /i\(a\.falcon===!0\?Ma\.manifest\.characters\.falcon:void 0\)/);
  assert.match(linker, /const hV=\["falconBack",[^\]]*"falconFront"\];/);
  assert.equal(linker.split('f("falconBack",t.falcon,!0)').length - 1, 1);
  assert.equal(linker.split('f("falconFront",t.falcon,!0)').length - 1, 1);
  // Blitz Beat, Free Falcon, Deadly Dive and Detecting.
  assert.equal(linker.split("falconFly$(").length - 1, 5);
});
