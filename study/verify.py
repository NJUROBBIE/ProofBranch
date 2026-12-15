"""Offline checks on accepted study runs. Only the Python standard library is used."""
from functools import lru_cache
from itertools import combinations
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parent))
import audit

POOL = audit.FUND // 2
OPT = {
    "clique": audit.largest(set(audit.neighbors)),
    "cover": next(k for k in range(len(audit.tests) + 1)
                  if any(audit.covered(c) == audit.targets for c in combinations(audit.tests, k)))
}
MANDATORY = {i for i in audit.tests if audit.covered(set(audit.tests) - {i}) != audit.targets}


def validate(case):
    mode = case["mode"]
    clique, k = mode == "clique", OPT[mode]
    domain = set(audit.neighbors if clique else audit.tests)
    best = 0 if clique else len(domain) + 1
    for candidate in case["finders"]:
        assert candidate["actor"] in (1, 2, 3)
        items = set(candidate["items"])
        assert items and items <= domain and len(items) == len(candidate["items"])
        if clique:
            assert len(items) > best and all(v in audit.neighbors[u] for u, v in combinations(items, 2))
        else:
            assert len(items) < best and audit.covered(items) == audit.targets
        best = len(items)
    assert best == k

    def walk(t, remaining, chosen):
        assert t["actor"] in (4, 5)
        if "certificate" in t:
            assert not {"left", "right", "pivot"}.intersection(t)
            audit.verify(clique, remaining, chosen, t["certificate"], k)
            return 1
        v = t["pivot"]
        assert v in remaining
        rest = remaining - {v}
        left = walk(t["left"], rest, chosen)
        right = walk(t["right"], rest & audit.neighbors[v] if clique else rest, chosen | {v})
        return left + right

    return walk(case["tree"], domain, set())


@lru_cache(None)
def count_children(mode, positive, negative, pivot):
    """Enumerate the size-k±1 search layer, not the set of feasible solutions.

    Keep the explicit path only. Implicit pruning, such as removing non-neighbors,
    does not shrink the reference layer used for the award.
    """
    clique = mode == "clique"
    domain = set(audit.neighbors if clique else audit.tests)
    required = set() if clique else MANDATORY
    assert not (required & (positive | negative))
    pool = sorted(domain - required - positive - negative)
    assert pivot in pool, "a mandatory pivot cannot allocate weighted prizes across actors"
    size = OPT[mode] + (1 if clique else -1) - len(required | positive)
    assert 0 <= size <= len(pool)
    left = right = 0
    for subset in combinations(pool, size):
        if pivot in subset:
            right += 1
        else:
            left += 1
    assert right * len(pool) == size * (left + right)
    return left, right


def work_children(mode, positive, negative, pivot):
    """Count the residual vertices or uncovered targets in each child."""
    if mode == "clique":
        rest = set(audit.neighbors) - positive - negative - {pivot}
        for v in positive:
            rest &= audit.neighbors[v]
        return len(rest), len(rest & audit.neighbors[pivot])
    missing = audit.targets - audit.covered(positive)
    return len(missing), len(missing - audit.tests[pivot])


def owners(node):
    if "certificate" in node:
        return {node["actor"]}
    return owners(node["left"]) | owners(node["right"])


def allocation(case, variant):
    assert variant in ("original", "bundle", "weighted", "work")
    progressive = variant in ("weighted", "work")
    mode, finders = case["mode"], case["finders"]
    credits = [0] * 6
    baseline = 1 if mode == "clique" else len(audit.tests)
    total = abs(OPT[mode] - baseline)
    if progressive and total:
        paid = 0
        for f in finders:
            progress = abs(len(f["items"]) - baseline)
            due = POOL * progress // total
            assert paid <= due <= POOL
            credits[f["actor"]] += due - paid
            paid = due
    else:
        credits[finders[-1]["actor"]] = POOL

    def award(t, prize, positive, negative):
        who = owners(t)
        if "certificate" in t or (progressive and len(who) == 1):
            credits[next(iter(who))] += prize
            return
        pivot = t["pivot"]
        if progressive:
            count = work_children if variant == "work" else count_children
            left, right = count(mode, positive, negative, pivot)
            assert left + right > 0
            right_prize = prize * right // (left + right)
        else:
            right_prize = prize - prize // 2
        award(t["left"], prize - right_prize, positive, negative | {pivot})
        award(t["right"], right_prize, positive | {pivot}, negative)

    award(case["tree"], POOL, frozenset(), frozenset())
    assert sum(credits) == audit.FUND and credits[0] == 0
    return credits


def check_receipts(run, case, leaves):
    """Check the local lab's one-transaction blocks and reproduce its totals."""
    rows, packets = run["receipts"], run["packets"]
    label = run["name"], run["variant"], run["cap"]
    assert len({r["hash"] for r in rows}) == len(rows), label
    for block, r in enumerate(rows, 1):
        assert r["ok"] is True and r["block"] == block, label
        assert re.fullmatch(r"0x[0-9a-fA-F]{64}", r["hash"]), label
        assert all(type(r[k]) is int and r[k] > 0 for k in ("gas", "bytes")), label
    splits = [r for r in rows if r["method"] == "split"]
    assert len(packets) == len(splits) + 1, label
    assert run["leaves"] == sum(p["leaves"] for p in packets) == leaves, label
    assert all(1 <= p["leaves"] <= run["cap"] for p in packets), label
    expected = [("deploy", 0)]
    for f in case["finders"]:
        expected.extend([("commit", f["actor"]), ("candidate", f["actor"])])
    expected.extend(("split", r["actor"]) for r in splits if r["actor"] in (4, 5))
    for p in packets:
        expected.extend([("commit", p["actor"]), ("close", p["actor"])])
    expected.extend(("withdraw", i) for i, amount in enumerate(run["credits"]) if int(amount))
    assert [(r["method"], r["actor"]) for r in rows] == expected, label

    solve = [r for r in rows if r["method"] != "withdraw"]
    work = solve[1:]
    stats = dict(transactions=len(solve), withdrawals=len(rows) - len(solve),
                 publicSplits=len(splits), deployment=rows[0]["gas"],
                 execution=sum(r["gas"] for r in work),
                 throughSolve=sum(r["gas"] for r in solve),
                 allGas=sum(r["gas"] for r in rows),
                 inputBytes=sum(r["bytes"] for r in work),
                 maxClose=max(r["gas"] for r in work if r["method"] == "close"))
    for field, value in stats.items():
        assert run[field] == value, (label, field, run[field], value)


def check(data):
    cases = {s["name"]: s for s in data["scenarios"]}
    assert cases and len(cases) == len(data["scenarios"]) and data["runs"]
    leaves = {name: validate(case) for name, case in cases.items()}
    explicit = {}
    for run in data["runs"]:
        name, variant = run["name"], run["variant"]
        case = cases[name]
        assert int(run["best"]) == OPT[case["mode"]], name
        expected = allocation(case, variant)
        actual = list(map(int, run["credits"]))
        assert actual == expected, (name, variant, run["cap"], expected, actual)
        check_receipts(run, case, leaves[name])
        if variant == "weighted" and len(owners(case["tree"])) > 1:
            root = case["tree"]["pivot"]
            counts = count_children(case["mode"], frozenset(), frozenset(), root)
            explicit[name] = dict(excluded=counts[0], included=counts[1], credits=expected)
    return dict(runs=len(data["runs"]), receipts=sum(len(r["receipts"]) for r in data["runs"]),
                optimum=OPT, leaves=leaves,
                mandatory=sorted(MANDATORY), enumerated=explicit)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Use Python without -O to enable assertions")
    data = json.loads((HERE / "results.json").read_text(encoding="utf-8"))
    print(json.dumps(check(data), indent=2))
