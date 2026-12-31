// A temporary PostgreSQL with the account schema, for the bag pack tests.
import {execFile, execFileSync, spawnSync} from "node:child_process";
import {promisify} from "node:util";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {randomUUID} from "node:crypto";

export const missing = ["initdb", "pg_ctl", "psql"].some(cmd => spawnSync(cmd, ["--version"]).status !== 0);
export const accountKey = "ro-survivors.account.v1", charactersKey = "ro-survivors.characters.v1", runKey = "ro-survivors.run.v1.hero";

// t.after registers the clean-up, as in node:test.
export function database(t) {
  const folder = mkdtempSync("/tmp/ro-bag-packs-");
  const env = {...process.env, LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C"};
  delete env.PGHOSTADDR;
  delete env.PGSERVICE;
  const run = (cmd, args) => execFileSync(cmd, args, {env, encoding:"utf8", stdio:"pipe", maxBuffer:1 << 28}).trim();
  const options = ["-XqAt", "-v", "ON_ERROR_STOP=1", "-h", folder, "-U", "postgres", "-d", "postgres"];
  const file = name => run("psql", [...options, "-f", name]);
  const sql = statement => { writeFileSync(folder + "/statement.sql", statement); return file(folder + "/statement.sql"); };
  const ctl = (...args) => run("pg_ctl", ["-D", folder + "/pg", ...args]);
  t.after(() => {
    try { ctl("-m", "immediate", "stop"); } catch {}
    rmSync(folder, {recursive:true, force:true});
  });
  run("initdb", ["-D", folder + "/pg", "-U", "postgres", "-E", "UTF8", "--no-locale", "--auth-local=trust", "--auth-host=reject"]);
  ctl("-o", "-k " + folder + " -h '' -c fsync=off", "-l", folder + "/pg.log", "start");
  const later = statement => promisify(execFile)("psql", [...options, "-c", statement], {env}).then(r => JSON.parse(r.stdout));
  return {sql, file, later, apply: name => file("server/" + name + ".sql")};
}

let made = 0;
export const item = (extra = {}) => ({uid:"gear-" + ++made, itemId:[1101, 1201, 2301, 2402][made % 4], refine:0, quality:made % 3, tier:3, ilvl:60,
  affixes:[{id:"str", value:made % 40 / 10}], cards:[null, null], jewels:[], src:"關卡\"" + made % 9 + "\\", ...extra});
export const newSave = count => ({format:"ro-survivors-save", version:1, exportedAt:"2026-12-30T00:00:00Z", uploadId:randomUUID(), data:{
  [charactersKey]:[{id:"hero", slot:0, level:50, jobLevel:30, look:{}, record:{wins:0, runs:0}, equipped:{}, stagesCleared:[]}],
  [accountKey]:{kafra:100, dust:5, cards:{4001:9}, jewels:{}, materials:{}, unlocks:[], inventory:Array.from({length:count}, () => item())},
  "ro-survivors.future":{保留:[1, null, "x"]}}});

const BASE = ["cloud-save", "player-profiles", "friends", "cloud-save-protection", "cloud-handoff", "game-security", "save-rejections",
  "town-friends", "friend-presence", "guilds", "guild-war", "guild-emblems", "guild-emblems-webp", "guild-emblem-admin", "guild-war-admin",
  "guild-levels", "guild-members", "guild-war-merit", "chat-history", "guild-level-curve", "cloud-run-sync", "cloud-full-transport"];
export function install(db) {
  db.file("tests/fixtures/guild-auth.sql");
  db.sql("create role service_role bypassrls; alter default privileges in schema public grant select on tables to service_role;");
  for (const name of BASE) db.apply(name);
  db.sql("update ro_guard.run_sync set enabled=true; update ro_guard.full_transport set rollout=100");
}
