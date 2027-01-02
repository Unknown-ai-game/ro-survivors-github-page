import assert from "node:assert/strict";
import test from "node:test";
import { indexInventory, inventoryPages, itemBonuses, itemTraits, skillCatalogue, sortGear } from "../ro-survivors-frontend-2026-12-02/standalone-inventory-skills.js";

const jobs = [{id:"mage", name:"魔法師"}, {id:"thief", name:"盜賊"}, {id:"assassin", name:"刺客"}];
const skillIds = {mage:["firebolt", "shared", "coldbolt"], thief:["throw_stone","shared"], assassin:["sonic_blow"]};
const catalogue = lineage => skillCatalogue(jobs, lineage, id => skillIds[id], id => ({name:id}), "普通攻擊");
const rules = {
  affixes: item => item.affixes ?? [],
  socketCount: tier => tier >= 3 ? 2 : 0,
  parseJewel: key => key === "invalid" ? null : { color:key[0], what:key.split(".")[1] },
  jewelValue: (_, item) => item.double ? 0.08 : 0.04
};
const gear = (uid, ...ids) => ({uid, affixes:ids.map(skill => ({skill,dmg:.15}))});
const index = items => indexInventory(items, catalogue(["thief","assassin"]), rules);
const groups = result => result.pages.flat().map(part => part.group.id);

test("base and promoted skill pools lead, even for skills shared with other jobs", () => {
  const items = [gear(1,"firebolt"),gear(2,"sonic_blow"),gear(3,"shared"),gear(4,"throw_stone"),gear(5,"basic"),gear(6)];
  const bag = index(items);
  assert.deepEqual(bag.groups.filter(g => g.own).map(g => g.id), ["throw_stone","shared","sonic_blow"]);
  assert.deepEqual(groups(inventoryPages(bag,"",true,"none")),
    ["throw_stone","shared","sonic_blow","firebolt","basic",""]);
  assert.deepEqual(bag.groups.find(g => g.id==="shared").job,"盜賊");
  const mage = indexInventory(items,catalogue(["mage"]),rules);
  assert.deepEqual(mage.groups.filter(g => g.own).map(g => g.id), ["firebolt","shared"]);
  assert.equal(mage.items.length,items.length);
});

test("a piece belongs to every distinct skill, once per group and once in filtered results", () => {
  const piece = {...gear(1,"firebolt"), tier:4, jewels:["r.firebolt.0","r.coldbolt.0"], double:true};
  const other = gear(2,"coldbolt");
  const empty = gear(3);
  const before = structuredClone(piece);
  const bag = index([piece,other,empty]);
  assert.deepEqual(bag.buckets.get("firebolt"), [piece]);
  assert.deepEqual(bag.buckets.get("coldbolt"), [piece,other]);
  assert.equal(Math.round(bag.bonuses.get(piece).get("firebolt")*100),23);
  assert.deepEqual(inventoryPages(bag,"*",true,"none").matches,[piece,other]);
  assert.deepEqual(groups(inventoryPages(bag,"firebolt",true,"none")),["firebolt"]);
  assert.deepEqual(inventoryPages(bag,"unknown",false,"none").pages,[]);
  assert.deepEqual(piece,before);
});

test("yellow utility, invalid gems, non-skill stats and closed sockets never inflate skill damage", () => {
  assert.deepEqual([...itemBonuses({tier:3,jewels:["y.firebolt.area.0","o.crit.0"]},rules)], [["firebolt",0]]);
  assert.deepEqual([...itemBonuses({tier:3,jewels:["invalid",null,"r.firebolt.0"]},rules)],[]);
  assert.deepEqual([...itemBonuses({tier:2,jewels:["r.firebolt.0"]},rules)],[]);
  assert.deepEqual([...itemBonuses({tier:3,jewels:["r.basic-mage.0"]},rules)],[["basic",.04]]);
});

test("large inventories preserve incoming sort order and contain no lost cells across page boundaries", () => {
  const items = Array.from({length:1363},(_,i)=>gear(i, i%2 ? "throw_stone":"firebolt"));
  const bag = index(items);
  const plain = inventoryPages(bag,"",false,"none").pages;
  assert.equal(plain.length,29);
  assert.deepEqual(plain.flatMap(page => page[0].items),items);
  const result = inventoryPages(bag,"",true,"none");
  assert.ok(result.pages.every(page => page.reduce((count,part)=>count+part.items.length,0)<=48));
  assert.equal(result.pages[1][0].offset,48);
  const rows = result.pages.flatMap(page=>page.flatMap(g=>g.items));
  assert.deepEqual(rows,[...items.filter(x=>x.uid%2),...items.filter(x=>!(x.uid%2))]);
});

test("short groups stay whole, legacy skills remain visible, and unnamed equipment comes last", () => {
  const items=[gear(1),...Array.from({length:9},(_,i)=>gear(i+2,"legacy_"+i))];
  const result=inventoryPages(index(items),"",true,"none");
  assert.deepEqual(result.pages.map(page=>page.length),[5,5]);
  assert.equal(result.pages[1].at(-1).group.name,"none");
  assert.equal(inventoryPages(index([]),"",true,"none").pages.length,0);
});

test("exclusion of any affix or socket takes precedence over a match on another skill", () => {
  const combo = {...gear(1,"firebolt"), tier:4, jewels:["r.coldbolt.0"]};
  const utility = {...gear(2), tier:4, jewels:["y.coldbolt.area.0"]};
  const plain = gear(3);
  const kept = gear(4,"firebolt");
  const bag = indexInventory([combo,utility,plain,kept,gear(5,"basic")],catalogue(["mage"]),rules,
    new Set(["coldbolt","basic"]));
  assert.deepEqual(bag.items,[plain,kept]);
  assert.deepEqual(inventoryPages(bag,"firebolt",false,"none").matches,[kept]);
  assert.deepEqual(inventoryPages(bag,"-",false,"none").matches,[plain]);
  assert.deepEqual(groups(inventoryPages(bag,"-",true,"none")),[""]);
});

test("the bag and the shop share one sort order, with ties left in place", () => {
  const items = [[1,5,3,10],[2,4,4,30],[3,5,4,20],[4,4,4,40],[5,5,4,20]].map(([uid,quality,tier,score]) => ({uid,quality,tier,score}));
  const order = mode => sortGear([...items],mode,item => item.tier,item => item.score).map(item => item.uid);
  assert.deepEqual(order("gs"),[4,2,3,5,1]);
  assert.deepEqual(order("skill"),order("gs"));
  assert.deepEqual(order("quality"),[3,5,1,4,2]);
  assert.deepEqual(order("tier"),[3,5,4,2,1]);
  assert.deepEqual(order("new"),[5,4,3,2,1]);
});

test("the shop's cards follow the gear, as their own last group when grouped", () => {
  const cards = [[4115,2],[4001,1]], piece = gear(1,"firebolt");
  const bag = index([piece]);
  assert.deepEqual(inventoryPages(bag,"",false,"none",cards,"cards").pages,[[{items:[piece,...cards]}]]);
  assert.deepEqual(groups(inventoryPages(bag,"",true,"none",cards,"cards")),["firebolt","extra"]);
  assert.deepEqual(groups(inventoryPages(bag,"",true,"none")),["firebolt"]);
});

test("traits come from refine, jewels, cards and every stat a piece improves", () => {
  const baseline = {int:1, str:1, critChance:.03, damageReduction:0, maxHp:0, maxHpPct:0, ext:{}};
  const add = (key, value) => ({apply: (stats, scale) => { stats[key] += value * scale; }});
  const traits = (item, ...bonuses) => [...itemTraits(item,{bonuses:() => bonuses},baseline)];
  assert.deepEqual(traits({refine:0,jewels:[null],cards:[null]}),[]);
  assert.deepEqual(traits({refine:4,jewels:[null,"g.int.0"],cards:[null,4115]}),["refined","jewels","cards"]);
  assert.deepEqual(traits({},add("int",2),add("critChance",.01),add("maxHpPct",.05)),["int","crit","hp"]);
  assert.deepEqual(traits({},add("damageReduction",-.1)),[],"a penalty is not a bonus");
  assert.equal(baseline.int,1);
  const items = [gear(1,"firebolt"),gear(2,"firebolt")];
  const left = indexInventory(items,catalogue(["mage"]),rules,new Set(),item => item.uid === 1);
  assert.deepEqual(left.items,[items[1]]);
});
