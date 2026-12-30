// Play one large account on a new and an old page, against a real database.
// OLD_REF=<commit> serves the old page's own save code from that commit.
// Without it the old page is a new one that is never offered bag packs.
import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {existsSync} from "node:fs";
import {chromium} from "playwright";
import {accountKey, charactersKey, database, install, item, missing, newSave, runKey} from "./helpers/bag-database.mjs";

if (missing) {
  console.log("Skipped: PostgreSQL is not installed");
  process.exit(0);
}
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const root = new URL("../", import.meta.url);
const owner = randomUUID(), email = "player@example.test", password = "Next-456";
// The game repairs incomplete items as it loads. These need no repair.
const drop = () => item({itemId: 1201, affixes: [], cards: []});
const cleanup = [], errors = [];
const db = database({after: job => cleanup.push(job)});
install(db);
db.apply("cloud-bag-packs");
db.sql(`update ro_guard.bag_sync set rollout=100; insert into auth.users values ('${owner}')`);
const server = spawn("python3", ["serve_local.py", "--no-browser", "--port", "0"], {cwd: root});
const oldFiles = ["cloud-save", "cloud-save-sync", "cloud-play", "official-account"];
const quote = value => value === null || value === undefined ? "null" : typeof value === "boolean" ? String(value)
  : typeof value === "object" ? "$ro$" + JSON.stringify(value) + "$ro$::jsonb" : "$ro$" + value + "$ro$";

// The few parts of PostgREST that the game uses for saves.
function rest(session, request) {
  const url = new URL(request.url()), name = url.pathname.split("/").at(-1);
  let query;
  if (url.pathname.includes("/rpc/")) {
    const body = request.postData();
    if (request.headers()["content-type"] === "text/plain") query = `select public.${name}($ro$${body}$ro$::text)`;
    else {
      const args = Object.entries(JSON.parse(body || "{}")).map(([key, value]) => `${key}=>${quote(value)}`).join(",");
      query = name === "ro_cloud_uploads" ? `select coalesce(json_agg(x),'[]') from public.${name}(${args}) x` : `select to_json(public.${name}(${args}))`;
    }
  } else {
    assert.equal(request.method(), "GET");
    assert.ok(["ro_cloud_saves", "ro_cloud_history"].includes(name));
    const only = ["owner_id", "revision", "save->>uploadId"].filter(key => url.searchParams.has(key))
      .map(key => `${key === "save->>uploadId" ? "save->>'uploadId'" : key}=${quote(url.searchParams.get(key).slice(3))}`);
    query = `select coalesce(json_agg(t),'[]') from (select ${url.searchParams.get("select")} from public.${name} where ${only.join(" and ")}) t`;
  }
  try {
    const text = db.sql(`\\set VERBOSITY verbose
      set role authenticated; set request.jwt.claims='{"sub":"${owner}","session_id":"${session}"}'; ${query}`);
    return {status: 200, json: text ? JSON.parse(text) : null};
  } catch (error) {
    const [, code, message] = String(error.stderr).match(/ERROR:\s+(\w+): (.*)/) ?? [];
    return {status: /^PT\d{3}$/.test(code) ? +code.slice(2) : 400, json: {code, message}};
  }
}

let browser;
async function open(base, old) {
  const context = await browser.newContext({viewport: old ? {width: 390, height: 740} : {width: 1280, height: 900},
    locale: "zh-TW", reducedMotion: "reduce", serviceWorkers: "block"});
  const page = await context.newPage();
  const session = randomUUID(), log = [];
  page.on("pageerror", error => { errors.push(error); console.error(error); });
  const user = {id: owner, email, aud: "authenticated", app_metadata: {}, user_metadata: {}};
  await page.route("**/cloud-save-config.json", route => route.fulfill({json: {
    supabaseUrl: new URL("cloud-test/", base).href, publishableKey: "sb_publishable_local_fixture", emailSender: "RO Survivors",
    turnstileSiteKey: "", sharedPassword: true, saveProtection: true, confirmedImports: true}}));
  if (old && process.env.OLD_REF) for (const file of oldFiles) {
    const body = execFileSync("git", ["show", `${process.env.OLD_REF}:ro-survivors-frontend-2026-12-02/${file}.js`], {cwd: root, encoding: "utf8"});
    assert.ok(!body.includes("bag_sync"));
    await page.route(`**/${file}.js`, route => route.fulfill({contentType: "text/javascript", body}));
  }
  const state = {page, log, lose: false, close: () => context.close()};
  await page.route("**/cloud-test/**", route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/token")) return route.fulfill({json: {access_token: "test-cloud-session", refresh_token: "test-refresh-token", expires_in: 3600, user}});
    if (path.endsWith("/user")) return route.fulfill({json: user});
    if (path.endsWith("/logout")) return route.fulfill({status: 204});
    if (path.endsWith("/ro_player_profiles")) return route.fulfill({json: [{handle: "fixture_player"}]});
    const answer = rest(session, request), name = path.split("/").at(-1), body = request.postData() ?? "";
    if (old && !process.env.OLD_REF) delete answer.json?.bag_sync;
    const kind = name !== "ro_cloud_commit" ? name.replace("ro_cloud_", "") : body.includes('"split":true') ? "split"
      : body.includes("ro-survivors-bag-v1") ? "patch" : body.includes("ro-survivors-run-v1") ? "run" : "full";
    if (kind !== "claim") log.push({kind, size: body.length, answer: answer.json, status: answer.status});
    if (kind === "patch" && state.lose) {
      state.lose = false;
      return route.abort("connectionreset");
    }
    return route.fulfill(answer);
  });
  await page.goto(base, {waitUntil: "domcontentloaded"});
  await page.waitForFunction(() => !document.getElementById("sp-play").disabled, undefined, {timeout: 120000});
  return state;
}

async function login({page, log}) {
  await page.locator("#sp-login-tab").click();
  const panel = page.locator("#sp-login-panel");
  await panel.locator('input[name="email"]').fill(email);
  await panel.locator('input[autocomplete="current-password"]').fill(password);
  await panel.locator('input[autocomplete="current-password"]').press("Enter");
  await page.locator("#charselect:not(.hidden)").waitFor({timeout: 20000}).catch(async error => {
    console.error(await panel.innerText().catch(() => ""), await page.locator("#cloud-device").innerText().catch(() => ""),
      JSON.stringify(log).slice(0, 1500));
    throw error;
  });
}

const local = page => page.evaluate(async keys => {
  const {progressStorage} = await import("./save-storage.js"), {saveKey} = await import("./save-slots.js");
  return Object.fromEntries(keys.map(key => [key, JSON.parse(progressStorage.getItem(saveKey(key)) ?? "null")]));
}, [charactersKey, accountKey]);

async function write(page, data) {
  await page.evaluate(async data => {
    const {progressStorage} = await import("./save-storage.js"), {saveKey} = await import("./save-slots.js");
    for (const [key, value] of Object.entries(data)) progressStorage.setItem(saveKey(key), JSON.stringify(value));
    window.dispatchEvent(new Event("ro-save-important"));
  }, data);
}

const stored = () => JSON.parse(db.sql("select save->'data' from public.ro_cloud_saves"));
const packed = () => db.sql("select pack_ids is not null from ro_guard.ro_cloud_saves") === "t";
function same(actual, expected, why) {
  for (const key of [charactersKey, accountKey]) assert.deepEqual(actual[key], expected[key], why + " " + key);
}

async function uploaded(device, why, from = 0) {
  const end = Date.now() + 15000;
  while (!isDeepStrictEqual(stored()[accountKey], (await local(device.page))[accountKey])) {
    if (Date.now() > end) assert.fail(`${why}: not uploaded, ${JSON.stringify(device.log.slice(from).map(r => [r.kind, r.status]))}`);
    await device.page.waitForTimeout(100);
  }
  await device.page.locator("#charselect .cloud-sync-status").filter({hasText: "進度已同步"}).waitFor({state: "attached", timeout: 10000});
}

// Change the stash as the game does, wait for the cloud, and compare it all.
async function play(device, why, change) {
  const data = await local(device.page), from = device.log.length;
  change(data[accountKey], data[charactersKey][0]);
  await write(device.page, data);
  await uploaded(device, why, from);
  same(stored(), data, why);
  const sent = device.log.slice(from);
  console.log(`  ${why}: ${sent.map(r => `${r.kind} ${Math.ceil(r.size / 1024)} KB`).join(", ")}`);
  return sent.map(r => r.kind);
}
const endLease = () => db.sql("update public.ro_cloud_leases set expires_at=now()-interval '1 second'");

try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("The local server did not start")), 15000);
    server.once("error", reject);
    server.stdout.on("data", chunk => {
      const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
      if (url) { clearTimeout(timer); resolve(url); }
    });
  });
  browser = await chromium.launch({...(existsSync(chrome) ? {executablePath: chrome} : {}), headless: true});

  const first = newSave(0);
  delete first.data["ro-survivors.future"];
  first.data[accountKey].inventory = Array.from({length: 2500}, drop);
  first.data[charactersKey] = [{id: "hero", name: "FixtureHero", job: "swordsman", slot: 0, level: 50, jobLevel: 30, record: {},
    look: {gender: "m", hair: 1, hairColor: 0, cloth: 0}}];
  db.sql(`insert into public.ro_cloud_saves(owner_id,save) values('${owner}',${quote(first)})`);

  console.log("A computer with the new page loads an unpacked save and sends only what changed");
  const computer = await open(base, false);
  await login(computer);
  // The game completes this bare character and hands out starter gear.
  await uploaded(computer, "starter gear");
  assert.deepEqual((await local(computer.page))[accountKey].inventory.slice(0, 2500), first.data[accountKey].inventory);
  assert.deepEqual(computer.log.map(r => r.kind).slice(0, 3), ["read", "split", "patch"]);
  assert.ok(packed() && !computer.log.some(r => r.kind === "full"));
  assert.deepEqual(await play(computer, "two drops", stash => stash.inventory.push(drop(), drop())), ["patch"]);
  assert.deepEqual(await play(computer, "refine", stash => { stash.inventory[1234].refine = 4; stash.kafra -= 10; }), ["patch"]);
  assert.deepEqual(await play(computer, "sell 40", stash => { stash.inventory = stash.inventory.filter((_, i) => i % 50 !== 7 || i > 2000); stash.kafra += 900; }), ["patch"]);
  assert.deepEqual(await play(computer, "money only", stash => { stash.kafra += 1; }), ["patch"]);
  const run = {v: 1, stage: "prontera", time: 12, player: {x: 0, y: 0}, charExp: {}, slots: [], weapons: [], passives: [], passiveRank: [],
    runItems: [], runLoot: [], runCards: [], bosses: [], pickups: []};
  await write(computer.page, {[runKey]: run});
  for (let i = 0; i < 100 && !stored()[runKey]; i++) await computer.page.waitForTimeout(100);
  assert.equal(computer.log.at(-1).kind, "run");
  assert.deepEqual(stored()[runKey], run);
  assert.deepEqual(await play(computer, "drops after a stage checkpoint", stash => stash.inventory.push(drop())), ["patch"]);
  const patches = computer.log.filter(r => r.kind === "patch");
  assert.ok(patches.every(r => r.size < 65536), "a patch fits the browser's limit for a closing page");

  console.log("A lost answer is recognised, without another full upload");
  computer.lose = true;
  const before = await local(computer.page);
  before[accountKey].inventory.push(drop());
  await write(computer.page, before);
  await computer.page.locator("#charselect .cloud-sync-status").filter({hasText: /無法連線至雲端存檔/}).waitFor({state: "attached", timeout: 8000});
  same(stored(), before, "the lost upload arrived");
  assert.deepEqual(await play(computer, "after the lost answer", stash => stash.inventory.push(drop())), ["read", "uploads", "split", "patch"]);

  console.log("The same account on a phone with the old page");
  const latest = await local(computer.page);
  await computer.close();
  endLease();
  const phone = await open(base, true);
  await login(phone);
  same(await local(phone.page), latest, "the old page restores a packed save");
  assert.ok(phone.log.some(r => r.kind === "saves") && !phone.log.some(r => ["read", "split", "patch"].includes(r.kind)));
  assert.deepEqual(await play(phone, "old page sells and finds items", stash => { stash.inventory.splice(100, 30); stash.inventory.push(drop()); }), ["full"]);
  assert.equal(packed(), false, "an old page returns to a whole save");
  assert.deepEqual(await play(phone, "old page refines", stash => { stash.inventory[3].refine = 2; }), ["full"]);
  const fromPhone = await local(phone.page);
  await phone.close();
  endLease();

  console.log("Back on the new page");
  const again = await open(base, false);
  await login(again);
  same(await local(again.page), fromPhone, "nothing from the old page is lost");
  assert.deepEqual(await play(again, "one more drop", stash => stash.inventory.push(drop())), ["split", "patch"]);

  console.log("Turning the feature off during play falls back to full saves");
  db.sql("update ro_guard.bag_sync set rollout=0");
  assert.deepEqual(await play(again, "declined", stash => { stash.dust = 9; }), ["patch", "full"]);
  assert.deepEqual(await play(again, "paused", stash => { stash.dust = 10; }), ["full"]);
  db.sql("update ro_guard.bag_sync set rollout=100");
  assert.deepEqual(await play(again, "no retry yet", stash => { stash.dust = 11; }), ["full"]);

  console.log("A reload resumes with patches");
  await again.page.reload({waitUntil: "domcontentloaded"});
  await again.page.locator("#charselect:not(.hidden)").waitFor({timeout: 120000});
  assert.deepEqual(await play(again, "after a reload", stash => { stash.inventory[0].refine = 1; }), ["split", "patch"]);
  await again.close();
  assert.deepEqual(errors, []);
  assert.equal(db.sql("select count(*) from ro_guard.save_rejections where outcome<>'warning'"), "0");
  console.log("Large saves verified between new and old pages" + (process.env.OLD_REF ? ` (${process.env.OLD_REF})` : ""));
} finally {
  await browser?.close();
  server.kill();
  for (const job of cleanup) job();
}
