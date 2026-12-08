// The Hunter's falcon: the perched look and its flights for the falcon skills.
// Learning the first talent of the Falcon tree teaches Blitz Beat, so that talent
// is also what puts the bird on the Hunter's shoulder, as Riding does for the Peco.
export const FALCON_TALENT = "hunter.0.blitz";
export const FALCON_JOBS = Object.freeze(["hunter"]);
// RO directions in which the left shoulder faces away from the camera (NE, E, SE):
// the perched bird is drawn behind the body there.
export const FALCON_BEHIND = Object.freeze([5, 6, 7]);
// Height of the flying bird above the ground, in sprite pixels (about the shoulder).
export const FALCON_LIFT = 58;

export function hasFalcon(character) {
  return FALCON_JOBS.includes(character?.job) && (character?.talents?.[FALCON_TALENT] ?? 0) > 0;
}

export function falconRole(dir) {
  return FALCON_BEHIND.includes(((dir % 8) + 8) % 8) ? "falconBack" : "falconFront";
}

// While a falcon is out, the perched layer is hidden. Flights count themselves in and
// out so the bird is back on the shoulder the moment the last one lands; each flight
// also keeps a short mark fresh, so one dropped without finishing (stage end,
// save/restore) cannot hide the perched bird for long.
const AWAY_MS = 250;
export function markFalconAway(view, now = performance.now()) {
  if (view) view.falconAwayUntil = now + AWAY_MS;
}
export function falconAway(view, now = performance.now()) {
  return !!view && (view.falconFlights ?? 0) > 0 && (view.falconAwayUntil ?? 0) > now;
}

const ease = p => p < .5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;

// Positions of one flight at `t` ms: out to the target, `dives` short dives on it,
// then back to wherever the player is now. Kept free of rendering for tests.
export function falconFlightPose(t, { from, target, home, out, stay, back, dives = 1 }) {
  if (t < out) {
    const p = ease(t / out);
    return { phase: "out", x: from.x + (target.x - from.x) * p, y: from.y + (target.y - from.y) * p,
      lift: FALCON_LIFT + 46 * Math.sin(Math.PI * p) - 28 * p, dx: target.x - from.x, dy: target.y - from.y };
  }
  if (t < out + stay) {
    const span = stay / Math.max(1, dives), local = ((t - out) % span) / span;
    // Each dive starts low on the target and climbs back before the next one.
    return { phase: "dive", x: target.x, y: target.y, lift: 18 + 34 * Math.sin(Math.PI * local) ** .7,
      dx: target.x - from.x, dy: target.y - from.y, local };
  }
  if (t < out + stay + back) {
    const p = ease((t - out - stay) / back);
    return { phase: "back", x: target.x + (home.x - target.x) * p, y: target.y + (home.y - target.y) * p,
      lift: FALCON_LIFT - 28 + 28 * p + 40 * Math.sin(Math.PI * p), dx: home.x - target.x, dy: home.y - target.y };
  }
  return null;
}

// A falcon flight effect in the game's fx format: `update(ms)` returns true when done.
// `deps` comes from the bundle: Pixi Sprite/Container and the RO direction helper.
export function createFalconFlight(game, sheet, target, deps, { out = 150, stay = 280, back = 380, dives = 1 } = {}) {
  const player = game.player;
  const view = player?.sprite;
  const glide = sheet?.actions?.glide, land = sheet?.actions?.land;
  if (!player || !glide || !land || !target) return null;
  const from = { x: player.x, y: player.y };
  const spot = { x: target.x, y: target.y };
  const bird = new deps.Sprite();
  game.fxLayer.addChild(bird);
  let t = 0, done = false;
  if (view) view.falconFlights = (view.falconFlights ?? 0) + 1;
  const finish = () => {
    if (!done) {
      done = true;
      bird.destroy();
      if (view) view.falconFlights = Math.max(0, (view.falconFlights ?? 1) - 1);
    }
    return true;
  };
  return {
    view: new deps.Container(),
    update(ms) {
      if (done) return true;
      t += ms;
      if (!target.dead) { spot.x = target.x; spot.y = target.y; }
      const pose = falconFlightPose(t, { from, target: spot, home: player, out, stay, back, dives });
      if (!pose || bird.destroyed) return finish();
      markFalconAway(view);
      const dir = deps.dirOf(pose.dx, pose.dy) % 8;
      let frame;
      if (pose.phase === "dive") {
        // The client's landing sequence: wings up, strike, wings up again.
        const seq = land.dirs[dir];
        frame = seq[Math.min(seq.length - 1, Math.floor(pose.local * seq.length))][0];
      } else {
        frame = glide.dirs[dir][0][0];
      }
      const texture = sheet.textures[frame];
      if (texture && bird.texture !== texture) {
        bird.texture = texture;
        bird.anchor.copyFrom(texture.defaultAnchor);
      }
      const at = game.screenPos(pose.x, pose.y, pose.lift);
      bird.position.set(at.x, at.y);
      bird.scale.set(game.pixelScale(pose.x, pose.y));
      return false;
    },
  };
}
