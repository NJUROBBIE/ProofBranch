"use strict";

// A fictional university library. Neither the rules nor these fixtures come
// from a production system. Only the named outcomes below are coverage goals.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const labels = [
  "仅供阅览，拒绝外借", "借书证过期", "已借满五册",
  "普通书借期 28 天", "教材借期 7 天",
  "无人排队，可续借", "有人排队，禁续借",
  "本馆直接备书", "跨馆调拨",
  "服务台保留 48 小时", "自助柜保留 24 小时"
];

function planLoan(input, hit = () => {}) {
  const {book, activeCard, borrowed, queue, transfer, locker} = input;
  if (book === "reference") {
    hit(0);
    return {ok: false, reason: "reading-room-only"};
  }
  if (!activeCard) {
    hit(1);
    return {ok: false, reason: "expired-card"};
  }
  if (borrowed >= 5) {
    hit(2);
    return {ok: false, reason: "quota"};
  }
  let days, renewable, route, keepHours;
  if (book === "textbook") { hit(4); days = 7; }
  else { hit(3); days = 28; }
  if (queue) { hit(6); renewable = false; }
  else { hit(5); renewable = true; }
  if (transfer) { hit(8); route = "transfer"; }
  else { hit(7); route = "local"; }
  if (locker) { hit(10); keepHours = 24; }
  else { hit(9); keepHours = 48; }
  return {ok: true, days, renewable, route, keepHours};
}

// Explicit expected output values. Three binary conditions follow a pairwise
// design (000, 110, 101, 011), crossed with both pickup methods.
const accepted = (days, renewable, route, keepHours) =>
  ({ok: true, days, renewable, route, keepHours});
const normal = {book: "regular", activeCard: true, borrowed: 4,
  queue: false, transfer: false, locker: false};
const fixtures = [
  ["普通书本馆服务台", {}, accepted(28, true, "local", 48)],
  ["普通书本馆自助柜", {locker: true}, accepted(28, true, "local", 24)],
  ["排队教材本馆服务台", {book: "textbook", queue: true}, accepted(7, false, "local", 48)],
  ["排队教材本馆自助柜", {book: "textbook", queue: true, locker: true}, accepted(7, false, "local", 24)],
  ["教材跨馆服务台", {book: "textbook", transfer: true}, accepted(7, true, "transfer", 48)],
  ["教材跨馆自助柜", {book: "textbook", transfer: true, locker: true}, accepted(7, true, "transfer", 24)],
  ["排队普通书跨馆服务台", {queue: true, transfer: true}, accepted(28, false, "transfer", 48)],
  ["排队普通书跨馆自助柜", {queue: true, transfer: true, locker: true}, accepted(28, false, "transfer", 24)],
  ["阅览专用书", {book: "reference"}, {ok: false, reason: "reading-room-only"}],
  ["过期借书证", {activeCard: false}, {ok: false, reason: "expired-card"}],
  ["已借满五册", {borrowed: 5}, {ok: false, reason: "quota"}]
];

function measure() {
  const tests = fixtures.map(([name, changes, expected], id) => {
    const input = {...normal, ...changes};
    const hits = [];
    assert.deepEqual(planLoan(input, i => hits.push(i)), expected, name);
    assert.equal(hits.length, new Set(hits).size);
    return {id, name, input, expected, hits};
  });
  assert.deepEqual(new Set(tests.flatMap(t => t.hits)), new Set(labels.keys()));
  return {labels, tests};
}

// Deliberately independent of any branch-and-bound algorithm. Enumerate both
// test subsets and goal subsets. This audit is for the small teaching example.
function audit({labels, tests}) {
  const subsets = n => Array.from({length: 2 ** n}, (_, bits) =>
    Array.from({length: n}, (_, i) => i).filter(i => (bits >> i) & 1));
  const covers = subsets(tests.length).filter(ids =>
    new Set(ids.flatMap(i => tests[i].hits)).size === labels.length);
  const packed = subsets(labels.length).filter(goals =>
    tests.every(t => goals.filter(g => t.hits.includes(g)).length <= 1));
  const min = Math.min(...covers.map(s => s.length));
  const max = Math.max(...packed.map(s => s.length));
  const solutions = covers.filter(s => s.length === min);
  return {subsets: 2 ** tests.length, min, count: solutions.length,
    example: solutions[0], max, witness: packed.find(s => s.length === max)};
}

if (require.main === module) {
  const data = measure();
  const result = audit(data);
  const file = path.join(__dirname, "coverage.json");
  if (process.argv.includes("--save")) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  } else {
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), data);
  }
  console.log(JSON.stringify(result));
}
module.exports = {planLoan, measure, audit};
