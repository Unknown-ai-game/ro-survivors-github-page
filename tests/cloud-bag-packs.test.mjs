import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {bagPacks, bagPatch} from "../ro-survivors-frontend-2026-12-02/cloud-save-sync.js";
import {accountKey, charactersKey, database, install, item, missing, newSave, runKey} from "./helpers/bag-database.mjs";

// A repeatable stream, so a failure can be run again.
function random(seed) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// What the game keeps: the acknowledged items of every pack.
function client(db, player) {
  const login = `set role authenticated; set request.jwt.claims='{"sub":"${player}","session_id":"${randomUUID()}"}';`;
  const json = statement => JSON.parse(db.sql(login + statement) || "null");
  const quote = value => "$ro$" + JSON.stringify(value) + "$ro$";
  const device = randomUUID();
  let revision = null, lease, packs = null, claim;
  return {
    login, json,
    get revision() { return revision; }, get packs() { return packs; }, get claim() { return claim; },
    enter() { claim = json(`select public.ro_cloud_claim('${device}')`); lease = claim.lease_id; revision = claim.head?.revision ?? null;
      // A slow machine must not outlive the 60-second lease.
      db.sql("update public.ro_cloud_leases set expires_at=now()+interval '1 hour'");
      return claim; },
    send(payload, base = revision) { return json(`select public.ro_cloud_commit('${lease}',${base ? `'${base}'` : "null"},${quote(payload)}::jsonb,null,false)`); },
    request: (payload, base = revision) => `${login} begin; select public.ro_cloud_commit('${lease}','${base}',${quote(payload)}::jsonb,null,false); select pg_sleep(0.2); commit;`,
    text(save) { return json(`select public.ro_cloud_commit(${quote({p_lease:lease, p_revision:revision, p_restore:null, p_manual:false, p_save:save})}::text)`); },
    manual(save) { const r = json(`select public.ro_cloud_commit('${lease}','${revision}',${quote(save)}::jsonb,null,true)`); revision = r.revision; packs = null; return r; },
    restore(old) { const r = json(`select public.ro_cloud_commit('${lease}','${revision}',null,'${old}',true)`); revision = r.revision; packs = null; return r; },
    full(save) { const r = this.text(save); if (r.revision) { revision = r.revision; packs = null; } return r; },
    split(save) {
      const r = this.send({format:"ro-survivors-bag-v1", split:true});
      if (!r.packs) return r;
      packs = bagPacks(save.data[accountKey].inventory, r.packs);
      assert.ok(packs);
      return r;
    },
    patch(save, list) {
      const body = structuredClone(save), {inventory, ...account} = body.data[accountKey];
      delete body.data[accountKey];
      return {format:"ro-survivors-bag-v1", body, account, count:inventory.length, packs:list};
    },
    // Exactly what the page sends. Its rare full save is not under test here.
    save(save) {
      const next = bagPatch(packs, save);
      if (!next) return {full:true};
      const r = this.send(next.payload);
      if (r.revision) { revision = r.revision; packs = next.accept(r.packs); assert.ok(packs); }
      return r;
    },
    read(old) {
      const r = json(`select public.ro_cloud_read(${old ? `'${old}'` : ""})`);
      if (r.bag) r.save.data[accountKey].inventory = r.bag;
      return r.save;
    },
    view: () => json("select save from public.ro_cloud_saves"),
  };
}

test("bag packs keep every save, history entry and check through install, use and rollback", {
  skip: missing && "PostgreSQL is not installed",
}, t => {
  const db = database(t), {sql, apply} = db;
  if (+sql("show server_version_num") < 150000) return t.skip("security_invoker views require PostgreSQL 15");
  install(db);
  const player = randomUUID(), other = randomUUID();
  sql(`insert into auth.users values ('${player}'),('${other}')`);
  const game = client(db, player);
  game.enter();
  let save = newSave(1234);
  const first = game.send(save, null);
  assert.ok(first.revision);
  game.enter();
  const everything = () => sql("select to_jsonb(s) from public.ro_cloud_saves s order by owner_id; select to_jsonb(h) from public.ro_cloud_history h order by owner_id,revision");
  const functions = () => sql(`select p.oid::regprocedure||md5(pg_get_functiondef(p.oid))||p.proacl::text from pg_proc p
    where pronamespace in ('public'::regnamespace,'ro_guard'::regnamespace) order by 1`);
  const originals = functions(), before = everything();
  apply("cloud-bag-packs");
  assert.equal(everything(), before, "installing changes no save");
  assert.throws(() => apply("cloud-bag-packs"), /already installed/);
  assert.throws(() => apply("cloud-run-sync"), /already extend/);
  assert.throws(() => apply("cloud-run-sync-rollback"), /Remove bag packs/);

  // Off: the old behaviour, and an unexpected request writes nothing.
  assert.equal(game.enter().bag_sync, undefined);
  assert.deepEqual(game.send({format:"ro-survivors-bag-v1", split:true}), {full:true});
  sql("update ro_guard.bag_sync set rollout=100");
  assert.equal(game.enter().bag_sync, 1);
  assert.deepEqual([game.claim.run_sync, game.claim.full_text], [1, 1]);

  // Splitting is not a save: same content, same revision, and safe to repeat.
  const head = game.revision, split = game.split(save);
  assert.equal(split.revision, head);
  assert.deepEqual(split.packs.map(p => p[1]), [...Array(12).fill(100), 34]);
  assert.deepEqual(game.split(save).packs, split.packs);
  assert.equal(everything(), before);
  assert.deepEqual(game.read(), save);
  assert.equal(sql("select count(*) from ro_guard.ro_cloud_saves where save::text like '%gear-%' or run_account::text like '%gear-%'"), "0");

  // A checkpoint still omits the account, on top of the packs.
  save = structuredClone(save);
  save.uploadId = randomUUID();
  save.data[runKey] = {time:1, runLoot:[], runCards:[]};
  const {[accountKey]:_, ...light} = save.data;
  const checkpoint = game.send({format:"ro-survivors-run-v1", body:{...save, data:light}});
  assert.ok(checkpoint.revision);
  game.enter();
  assert.deepEqual(game.view(), save);
  game.split(save);

  // A settlement: the run goes, loot arrives, a card moves into a slot.
  const settled = structuredClone(save), bag = settled.data[accountKey];
  delete settled.data[runKey];
  settled.uploadId = randomUUID();
  bag.kafra = 90; bag.cards[4001] = 8;
  bag.inventory[205].cards[0] = 4001; bag.inventory[7].refine = 3;
  bag.inventory.push(item(), item());
  bag.inventory = bag.inventory.filter((_, i) => i % 10 !== 4);
  const packed = sql("select count(*) from ro_guard.bag_packs");
  const refused = [
    game.patch(settled, [999999]),
    game.patch(settled, game.packs.map(p => p.id)),
    {...game.patch(settled, game.packs.map(p => p.id)), count:1234.5},
    game.patch(settled, [game.packs[0].id, game.packs[0].id]),
    game.patch(settled, [{id:game.packs[0].id, drop:[100]}]),
    game.patch(settled, [{id:game.packs[0].id, drop:[1, 1]}]),
    game.patch(settled, [game.packs[0].id, [JSON.parse(game.packs[0].text)[3]]]),
    game.patch(settled, [[item({uid:7})]]),
    game.patch(settled, [[item({affixes:"bad"})]]),
    game.patch(settled, [[]]),
    game.patch(settled, "all"),
    {...game.patch(settled, []), account:{...bag}},
  ];
  for (const bad of refused) assert.deepEqual(game.send(bad), {full:true}, JSON.stringify(bad.packs).slice(0, 80));
  assert.equal(sql("select count(*) from ro_guard.bag_packs"), packed, "a refused save leaves nothing behind");
  assert.deepEqual(game.view(), save);
  assert.deepEqual(game.send(game.patch(settled, []), randomUUID()), {conflict:true});
  assert.ok(game.save(settled).revision);
  assert.deepEqual(game.view(), settled);
  assert.deepEqual(game.read(), settled);
  assert.deepEqual(Object.keys(game.json("select public.ro_cloud_read()")), ["revision", "updated_at", "save", "bag"], "never the account ID");
  assert.equal(sql(`select run_account_bytes+octet_length(save::text)=octet_length((select save from public.ro_cloud_saves)::text) from ro_guard.ro_cloud_saves`), "t");
  assert.deepEqual(game.save(settled).revision, game.revision, "an identical save is not a new revision");

  // Another player sees nothing. The service account sees whole saves.
  const stranger = client(db, other);
  stranger.enter();
  assert.equal(stranger.json("select to_json(count(*)) from public.ro_cloud_saves"), 0);
  assert.equal(stranger.json("select to_json(count(*)) from public.ro_cloud_history"), 0);
  assert.equal(stranger.json(`select public.ro_cloud_read('${game.revision}')`), null);
  assert.throws(() => stranger.json("select to_json(count(*)) from ro_guard.bag_packs"), /permission denied/);
  assert.deepEqual(JSON.parse(sql("set role service_role; select save from public.ro_cloud_saves")), settled);

  // A lost pack must never look like a smaller stash.
  sql(`create table saved as select * from ro_guard.bag_packs where id=${game.packs[2].id}; delete from ro_guard.bag_packs where id=${game.packs[2].id}`);
  assert.equal(game.view().data[accountKey].inventory, "packed");
  assert.throws(() => game.read(), /incomplete/);
  assert.throws(() => db.sql(game.login + `select public.ro_cloud_commit(null,null,null)`) && apply("cloud-bag-packs-rollback"), /rollout to 0/);
  sql("insert into ro_guard.bag_packs overriding system value select * from saved; drop table saved");
  assert.deepEqual(game.read(), settled);

  // A full save, a manual one and a restore all return to a whole stash.
  const manual = structuredClone(settled);
  manual.uploadId = randomUUID(); manual.data[accountKey].kafra = 91;
  const archived = game.revision;
  game.manual(manual);
  assert.deepEqual(game.view(), manual);
  assert.equal(sql("select pack_ids is null and run_account is null from ro_guard.ro_cloud_saves"), "t");
  assert.equal(sql(`select count(*) from ro_guard.ro_cloud_history where revision='${archived}' and pack_ids is not null`), "1");
  assert.deepEqual(game.read(archived), settled);
  assert.deepEqual(game.json(`select to_json(array(select public.ro_cloud_uploads('${settled.uploadId}')))`), [archived]);
  // A page from before packs reads the same rows, as text rather than jsonb.
  assert.deepEqual(game.json(`select to_json(array(select revision from public.ro_cloud_history where save->>'uploadId'='${settled.uploadId}'))`), [archived]);
  assert.deepEqual(game.json(`select save from public.ro_cloud_history where revision='${archived}'`), settled);
  assert.equal(sql("select string_agg(data_type,',') from information_schema.columns where table_schema='public' and table_name in ('ro_cloud_saves','ro_cloud_history') and column_name='save'"), "json,json");
  game.split(manual);
  game.restore(archived);
  assert.deepEqual(game.view().data, settled.data);

  // The rollback returns the original schema, functions and content.
  save = game.view();
  game.split(save);
  save.uploadId = randomUUID(); save.data[accountKey].dust = 6;
  assert.ok(game.save(save).revision);
  assert.throws(() => apply("cloud-bag-packs-rollback"), /rollout to 0/);
  sql("update ro_guard.bag_sync set rollout=0");
  assert.deepEqual(game.send({format:"ro-survivors-bag-v1", split:true}), {full:true});
  const last = everything();
  apply("cloud-bag-packs-rollback");
  assert.equal(everything(), last);
  assert.equal(functions(), originals);
  assert.equal(sql("select count(*) from pg_class where relname like '%bag%'"), "0");
  save.uploadId = randomUUID(); save.data[accountKey].dust = 7;
  assert.ok(game.full(save).revision);
  apply("cloud-bag-packs");
  assert.deepEqual(game.view(), save);
});

test("the existing save, handoff, guild and transport checks pass with bag packs on", {
  skip: missing && "PostgreSQL is not installed",
}, async t => {
  const db = database(t), {sql} = db;
  if (+sql("show server_version_num") < 150000) return t.skip("security_invoker views require PostgreSQL 15");
  install(db);
  db.apply("cloud-bag-packs");
  sql("update ro_guard.bag_sync set rollout=100");
  for (const name of ["cloud-save-protection", "game-security", "save-rejections", "cloud-handoff", "guild-levels", "cloud-run-sync", "cloud-full-transport"]) {
    // Pages read json from the views. Compare it as jsonb, as before.
    db.sql(readFileSync("tests/" + name + ".sql", "utf8").replace(/(?<!set )\bsave(?=(=|->|#>|\?| is | from public\.ro_cloud_(saves|history)))/g, "save::jsonb"));
  }
  sql("update ro_guard.run_sync set enabled=true; update ro_guard.full_transport set rollout=100");

  // Two devices send different packs for the same version. One must lose.
  const player = randomUUID();
  sql(`insert into auth.users values ('${player}')`);
  const game = client(db, player);
  game.enter();
  const save = newSave(400);
  assert.ok(game.send(save, null).revision);
  game.enter();
  game.split(save);
  const both = [1, 2].map(n => {
    const next = structuredClone(save);
    next.uploadId = randomUUID();
    next.data[accountKey].inventory.push(...Array.from({length:n}, () => item()));
    return {next, payload:game.patch(next, [...game.packs.map(p => p.id), next.data[accountKey].inventory.slice(400)])};
  });
  const results = await Promise.all(both.map(b => db.later(game.request(b.payload))));
  assert.equal(results.filter(r => r.conflict).length, 1);
  assert.deepEqual(game.view(), both[results.findIndex(r => r.revision)].next);
  assert.equal(sql("select count(*) from ro_guard.bag_packs"), "5", "the refused upload stored nothing");
});

test("bag packs match the complete save after hundreds of random changes", {
  skip: missing && "PostgreSQL is not installed",
}, t => {
  const db = database(t), {sql} = db;
  if (+sql("show server_version_num") < 150000) return t.skip("security_invoker views require PostgreSQL 15");
  install(db);
  db.apply("cloud-bag-packs");
  sql("update ro_guard.bag_sync set rollout=100");
  const seed = Number(process.env.BAG_SEED) || 20261230, next = random(seed), pick = n => Math.floor(next() * n);
  const player = randomUUID();
  sql(`insert into auth.users values ('${player}')`);
  const game = client(db, player);
  game.enter();
  let save = newSave(700), declined = 0, packed = 0;
  assert.ok(game.send(save, null).revision);
  game.enter();
  game.split(save);
  const past = new Map();
  for (let step = 0; step < (Number(process.env.BAG_STEPS) || 200); step++) {
    const before = save, account = (save = structuredClone(save)).data[accountKey], bag = account.inventory;
    save.uploadId = randomUUID();
    for (let n = 1 + pick(3); n--;) switch (pick(9)) {
      case 0: case 1: for (let i = pick(12); i-- >= 0;) bag.push(item()); break;
      case 2: { const g = bag[pick(bag.length)]; if (g) g.refine = Math.min(10, g.refine + 1); break; }
      case 3: { const g = bag[pick(bag.length)]; if (g) g.owner = g.owner ? undefined : "hero"; break; }
      case 4: { const at = pick(bag.length); bag.splice(at, pick(150)); break; }
      case 5: { const rest = pick(7); account.inventory.splice(0, Infinity, ...bag.filter((_, i) => i % 7 !== rest)); break; }
      case 6: { const g = bag[pick(bag.length)]; if (g && !g.cards[0] && account.cards[4001] > 0) { g.cards[0] = 4001; account.cards[4001]--; } break; }
      case 7: account.kafra += pick(50); break;
      case 8: { const [g] = bag.splice(pick(bag.length), 1); if (g) bag.splice(pick(bag.length + 1), 0, g); break; }
    }
    save = JSON.parse(JSON.stringify(save));
    if (save.data[accountKey].inventory.length < 320) for (let i = 0; i < 400; i++) save.data[accountKey].inventory.push(item());
    const head = game.revision;
    past.set(head, before);
    // Hours of play in seconds: keep the lease. The gain allowances run out and only warn.
    if (step % 20 === 0) sql("update public.ro_cloud_leases set expires_at=now()+interval '1 hour'");
    let result = game.packs ? game.save(save) : {full:true};
    if (result.full) {
      declined++;
      result = game.full(save);
      game.split(save);
    } else packed++;
    const why = `seed ${seed} step ${step}`;
    assert.ok(result.revision, why + " " + JSON.stringify(result));
    if (result.revision === head) { // Nothing changed after all, so nothing was written.
      assert.deepEqual(save.data, before.data, why);
      save = before;
    }
    if (sql(`select save::jsonb=$ro$${JSON.stringify(save)}$ro$::jsonb from public.ro_cloud_saves`) !== "t") assert.deepEqual(game.view(), save, why);
    if (step % 10 === 0) assert.deepEqual(game.read(), save, why);
    if (step % 15 === 0) sql("update public.ro_cloud_history set archived_at=archived_at-interval '6 minutes'");
  }
  t.diagnostic(`${packed} packed, ${declined} full; warnings: ${sql("select reason,count(*) from ro_guard.save_rejections group by reason").replaceAll("\n", ", ") || "none"}`);
  assert.equal(declined, 0, "ordinary changes never need the whole stash");
  // Every recovery point is exactly the save it was taken from.
  const points = sql("select revision from public.ro_cloud_history").split("\n");
  assert.ok(points.length > 5 && points.length <= 10);
  for (const revision of points) assert.deepEqual(game.read(revision), past.get(revision), revision);
  // Packs nothing refers to go at the next recovery point.
  sql(`select ro_guard.archive_save('${player}')`);
  assert.equal(sql(`select count(*) from ro_guard.bag_packs where id not in (select unnest(pack_ids) from ro_guard.ro_cloud_saves
    where pack_ids is not null union select unnest(pack_ids) from ro_guard.ro_cloud_history where pack_ids is not null)`), "0");
});
