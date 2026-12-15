"use strict";

const assert = require("node:assert/strict");
const {bit, ids, load, mask} = require("../adapters.cjs");

const ascending = (a, b) => a - b;
const covered = (rows, items) => items.reduce((m, i) => m | rows[i], 0n);

// Reconstruct links from split order. A later replay can allocate different IDs.
function archivedPlan(mode) {
  const log = require("../session-" + mode + ".json");
  assert.equal(log.mode, mode);
  assert.equal(log.snapshot.status, "solved");
  const tree = {}, live = new Map([[1, tree]]), finders = [];
  let next = 2;
  for (const {name, args, result} of log.calls) {
    if (result.status !== "accepted") continue;
    if (name === "candidate") {
      finders.push({actor: 1, items: args.items.slice()});
      continue;
    }
    const node = live.get(args.id);
    assert(live.delete(args.id), "unknown or consumed session branch");
    if (name === "split") {
      Object.assign(node, {pivot: args.pivot, left: {}, right: {}});
      live.set(next++, node.left);
      live.set(next++, node.right);
    } else {
      assert.equal(name, "proof");
      node.certificate = structuredClone(args.certificate);
    }
  }
  assert.equal(live.size, 0);
  assert.equal(finders.length, 1);
  assert.deepEqual(finders[0].items, log.snapshot.items);
  return {tree, finders};
}

function teamCandidates(task) {
  const {rows, universe} = task;
  const all = rows.map((_, i) => i);
  // First use descending IDs, then recompute degrees after each restriction.
  function growClique(byDegree) {
    const picked = [];
    let remaining = all.slice().reverse();
    while (remaining.length) {
      if (byDegree) {
        const pool = mask(remaining);
        const degree = i => ids(rows[i] & pool).length;
        remaining.sort((a, b) => degree(b) - degree(a) || a - b);
      }
      const v = remaining[0];
      picked.push(v);
      remaining = remaining.filter(i => rows[v] & bit(i));
    }
    return picked.sort(ascending);
  }
  // Keep all indispensable tests. Fill the rest by prefix, useful tests in
  // input order, or greatest marginal gain, breaking ties by smaller ID.
  function buildCover(policy) {
    const picked = all.filter(i => covered(rows, all.filter(j => j !== i)) !== universe);
    const pool = all.filter(i => !picked.includes(i));
    let missing = universe & ~covered(rows, picked);
    while (missing) {
      assert(pool.length);
      if (policy === "gain") {
        const gain = i => ids(rows[i] & missing).length;
        pool.sort((a, b) => gain(b) - gain(a) || a - b);
      }
      const v = pool.shift();
      if (policy === "prefix" || (rows[v] & missing)) picked.push(v);
      missing &= ~rows[v];
    }
    return picked.sort(ascending);
  }
  const sequence = task.maximize
    ? [growClique(false), growClique(true), task.find()]
    : ["prefix", "useful", "gain"].map(buildCover);
  return sequence.map((items, i) => ({actor: i + 1, items}));
}

function checkCandidates(task, finders) {
  const {rows, universe, maximize} = task;
  let best = maximize ? 0 : rows.length + 1;
  for (const {items} of finders) {
    const m = mask(items, rows.length);
    assert(m && (maximize ? items.length > best : items.length < best));
    if (maximize) {
      for (const i of items) assert.equal(rows[i] & m, m ^ bit(i));
    } else {
      assert.equal(covered(rows, items), universe);
    }
    best = items.length;
  }
  assert.equal(best, task.find().length);
  return best;
}

// Check the submitted witness itself, even when an alternative one exists.
function checkLeaf(task, remaining, chosen, certificate, best) {
  const data = task.encode(certificate);
  if (task.maximize) {
    let rest = mask(remaining);
    assert(chosen.length + data.length <= best);
    for (const group of data) {
      assert(group && (group & rest) === group);
      for (const i of ids(group)) assert.equal(task.rows[i] & group, 0n);
      rest ^= group;
    }
    assert.equal(rest, 0n);
  } else {
    const [packed] = data;
    const missing = task.universe & ~covered(task.rows, chosen);
    assert.equal(packed & ~missing, 0n);
    if (!packed && (missing & ~covered(task.rows, remaining))) return;
    assert(chosen.length + ids(packed).length >= best);
    for (const i of remaining) assert(ids(task.rows[i] & packed).length <= 1);
  }
}

function scenario(name) {
  const names = ["clique", "cover", "team-clique", "team-cover",
    "forced-cover", "extra-clique", "extra-cover"];
  if (!names.includes(name)) throw new Error("unknown scenario");
  const mode = name.endsWith("clique") ? "clique" : "cover";
  const task = load(mode), archive = archivedPlan(mode);
  const team = name.startsWith("team-"), forced = name === "forced-cover";
  const finders = team ? teamCandidates(task) : archive.finders;
  const best = checkCandidates(task, finders);
  let plan = archive.tree;
  if (mode === "clique" && name !== mode) {
    plan = {pivot: 33, left: {}, right: {}};
  } else if (forced) {
    plan = {pivot: 8, left: {}, right: plan};
  } else if (name === "extra-cover") {
    assert(plan.left.left.certificate);
    plan.left.left = {pivot: 2, left: {}, right: {}};
  }

  function build(node, remaining, chosen, actor) {
    const {pivot} = node;
    if (pivot === undefined) {
      let certificate = node.certificate;
      if (forced || certificate === undefined) {
        const witness = task.inspect({remaining, chosen}, best);
        assert(witness.ok, "new leaf cannot exclude a better candidate");
        if (forced && actor === 5) assert.equal(witness.bound, "infeasible");
        certificate = witness.certificate;
      }
      checkLeaf(task, remaining, chosen, certificate, best);
      return {certificate, actor};
    }
    assert(remaining.includes(pivot));
    const root = node === plan;
    const rest = remaining.filter(i => i !== pivot);
    const neighbors = task.maximize ? rest.filter(i => task.rows[pivot] & bit(i)) : rest;
    return {
      pivot,
      left: build(node.left, rest, chosen, root && forced ? 5 : actor),
      right: build(node.right, neighbors, [...chosen, pivot], root && team ? 5 : actor),
      actor: root && forced ? 5 : actor
    };
  }
  const tree = build(plan, task.rows.map((_, i) => i), [], 4);
  return {name, mode, finders, tree};
}

module.exports = {scenario};
