// PostgreSQL JSONB may reorder object properties. Array order is progress.
export async function progressDigest(data) {
  const json = JSON.stringify(data, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function sameProgress(left, right) {
  return left.size === right.size && [...left].every(([key, value]) => right.get(key) === value);
}

// Only an acknowledged snapshot from this lease can supply the omitted
// account block. lastLocal also tracks attempted writes, so it is not a base.
export function runCheckpoint(confirmed, {owner, lease, revision, entries, save}) {
  if (!owner || !lease || !revision || confirmed?.owner !== owner || confirmed.lease !== lease ||
      confirmed.revision !== revision) return null;
  if (!entries.has(accountKey) || !save.data[accountKey] || !Array.isArray(save.data["ro-survivors.characters.v1"]) ||
      save.data["ro-survivors.characters.v1"].some(hero =>
        ["inventory", "kafra", "dust", "cards", "materials", "jewels", "unlocks"].some(key => Object.hasOwn(hero, key)))) {
    return null;
  }
  // A removed run can be a settlement. Keep that whole transaction intact.
  for (const key of confirmed.entries.keys()) if (!entries.has(key)) return null;
  let changedRun = false;
  for (const [key, value] of entries) {
    if (value === confirmed.entries.get(key)) continue;
    if (!key.startsWith("ro-survivors.run.v1.")) return null;
    changedRun = true;
  }
  if (!changedRun) return null;
  const data = {...save.data};
  delete data[accountKey];
  // Never send a truncated v1 save, even to an older server after rollback.
  return {format: "ro-survivors-run-v1", body: {...save, data}};
}

// A large stash is stored in packs of items that never change. Send the changed
// packs and name the rest, instead of uploading the whole stash every time.
const accountKey = "ro-survivors.account.v1";
const bagFormat = "ro-survivors-bag-v1";
const packSize = 100;
const maxFresh = 2000; // The server asks for the full save above this.
export const minBagItems = 300;
export const bagSplit = {format: bagFormat, split: true};

const makePack = (id, items) => ({id, uids: items.map(item => item.uid), text: JSON.stringify(items)});

// Match the server's list of [id, item count] to the stash of that revision.
export function bagPacks(inventory, list) {
  let at = 0;
  const packs = list.map(([id, count]) => makePack(id, inventory.slice(at, at += count)));
  return at === inventory.length ? packs : null;
}

// packs hold the acknowledged stash, in order. Returns null when the full save
// is the better or the only choice.
export function bagPatch(packs, save) {
  const {[accountKey]: stash, ...data} = save.data;
  const inventory = stash?.inventory;
  if (!Array.isArray(inventory) || inventory.length < minBagItems) return null;
  const place = new Map(inventory.map((item, i) => [item?.uid, i]));
  if (place.size !== inventory.length || ![...place.keys()].every(uid => typeof uid === "string")) return null;

  // Keep a pack only where its remaining items are still together and equal.
  const parts = [];
  let at = 0;
  const rest = end => { if (end > at) parts.push({items: inventory.slice(at, end)}); };
  for (const pack of packs) {
    const drop = pack.uids.flatMap((uid, i) => place.has(uid) ? [] : [i]);
    const count = pack.uids.length - drop.length;
    if (!count) continue;
    const start = place.get(pack.uids.find(uid => place.has(uid)));
    if (start < at) continue;
    const items = inventory.slice(start, start + count);
    const gone = new Set(drop);
    const text = drop.length ? JSON.stringify(JSON.parse(pack.text).filter((_, i) => !gone.has(i))) : pack.text;
    if (JSON.stringify(items) !== text) continue;
    rest(start);
    parts.push({pack, drop, items});
    at = start + count;
  }
  rest(inventory.length);

  // Join small neighbours, or every few drops would leave another tiny pack.
  let fresh = parts.reduce((sum, part) => sum + (part.pack ? 0 : part.items.length), 0);
  const joined = [];
  const loose = part => part && (!part.pack || part.items.length < packSize / 2);
  for (const part of parts) {
    const last = joined.at(-1);
    const added = [last, part].reduce((sum, p) => sum + (p?.pack ? p.items.length : 0), 0);
    if (loose(last) && loose(part) && fresh + added <= maxFresh) {
      fresh += added;
      joined[joined.length - 1] = {items: last.items.concat(part.items)};
    } else joined.push(part);
  }
  if (fresh > maxFresh) return null;
  const next = joined.flatMap(part => part.pack ? [part] :
    Array.from({length: Math.ceil(part.items.length / packSize)}, (_, i) =>
      ({items: part.items.slice(i * packSize, (i + 1) * packSize)})));

  const {inventory: _, ...account} = stash;
  return {
    payload: {format: bagFormat, body: {...save, data}, account, count: inventory.length,
      packs: next.map(({pack, drop, items}) => !pack ? items : drop.length ? {id: pack.id, drop} : pack.id)},
    // The packs to compare with next time, under the ids the server returned.
    accept: ids => Array.isArray(ids) && ids.length === next.length ? next.map(({pack, drop, items}, i) =>
      pack && !drop.length ? pack : makePack(ids[i], items)) : null,
  };
}

// The server returns a packed stash beside the save.
export function joinBag(row) {
  if (!row) return null;
  const {bag, revision, updated_at, save} = row;
  if (bag) save.data[accountKey].inventory = bag;
  return {revision, updated_at, save};
}

// Allow a short burst of sales, upgrades or drops. Sustained play uses 30
// writes/minute, leaving room under the 48/minute limit for handoff and exit.
export function createCheckpointBudget() {
  const interval = 2000;
  const capacity = 8 * interval;
  // Drops and level-ups inside a run are only a resumable snapshot until it is
  // settled. Each upload carries all pending drops, so they wait for each other.
  const runInterval = 10000;
  let credit = capacity, updated = 0, lastSent = -Infinity;
  function refill(now) {
    credit = Math.min(capacity, credit + Math.max(0, now - updated));
    updated = now;
  }
  return {
    delay(now) {
      refill(now);
      return Math.max(0, interval - credit);
    },
    runDelay(now) {
      return Math.max(0, lastSent + runInterval - now);
    },
    sent(now) {
      refill(now);
      credit = Math.max(0, credit - interval);
      lastSent = now;
    },
  };
}

// Not bound to the play lease: a phone that was away past its expiry gets a
// new one, and must still recognise the save it uploaded just before.
export function uploadReceipt({owner, revision, uploadId, digest}) {
  return progressDigest([owner, revision ?? null, uploadId, digest]);
}

// Only a fresh read of an exact attempted write can establish a new base. An
// unanswered upload can still arrive after the next one was sent, so every
// attempt since the last confirmed version counts.
// A history restore replays a complete save, upload ID included, under a new
// revision. copies() lists the history revisions that hold the upload ID.
export async function recoverUpload({owner, base, receipts, cloud, copies}) {
  if (!receipts.length || !cloud?.uploadId || !cloud.revision || !cloud.digest ||
      cloud.revision === base?.revision || (base && base.owner !== owner)) return null;
  const {revision, uploadId, digest} = cloud;
  if (!receipts.includes(await uploadReceipt({owner, revision: base?.revision, uploadId, digest}))) return null;
  // A device handoff also files the current revision in history. Any other
  // revision holding this upload means the cloud was rolled back to it.
  const replayed = (await copies(uploadId)).some(copy => copy.revision !== revision);
  return replayed ? null : {owner, revision, digest};
}

export function reconcileProgress({owner, base, local, cloud, hasLocal, legacy = false}) {
  if (!cloud) {
    if (!hasLocal) return "idle";
    // An existing account whose last cloud save disappeared is not a first upload.
    return base ? "missing" : "upload";
  }
  if (local === cloud.digest) return "adopt";
  // Only an unchanged, verified cloud version can accept local changes.
  // The old shared slot could also have been edited by a guest.
  if (hasLocal && !legacy && base?.owner === owner &&
      base.revision === cloud.revision && base.digest === cloud.digest) return "upload";
  return "restore";
}
