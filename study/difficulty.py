"""Offline proof-tree size for the two teaching cases. Python 3.10+, standard library.

Run python -B study/difficulty.py to recompute, or add --save to update difficulty.json.
The unit of work is a binary split or a verified leaf under ProofBoard's certificate
rules with a fixed feasible incumbent. This measures neither search time nor gas.
"""

import argparse
import json
from fractions import Fraction
from functools import cache
from itertools import combinations
from pathlib import Path


BASE = Path(__file__).resolve().parents[1]


def read(name):
    return json.loads((BASE / name).read_text(encoding="utf-8"))


def bits(mask):
    while mask:
        low = mask & -mask
        yield low.bit_length() - 1
        mask ^= low


def counts(splits):
    # Every split has two children, including an infeasible child.
    return {"minSplits": splits, "minLeaves": splits + 1}


def reward_comparison(branches, rows, universe, best):
    """Compare ideal exclusion shares before any rounding of payouts."""
    optional = [b for b in branches if "unreachable" not in b["exclude"]]
    pivots = [b["pivot"] for b in optional]
    compulsory = len(rows) - len(pivots)
    # The first improving layer has best - 1 tests, including all compulsory tests.
    layer = list(combinations(pivots, best - 1 - compulsory))
    assert len(pivots) == 8 and len(layer) == 28
    shares = {"equal": [], "boundaryCombinations": [], "uncoveredTargets": []}
    reference = []
    for b in optional:
        i = b["pivot"]
        left, right = b["exclude"]["minLeaves"], b["include"]["minLeaves"]
        reference.append(Fraction(left, left + right))
        shares["equal"].append(Fraction(1, 2))
        shares["boundaryCombinations"].append(Fraction(sum(i not in s for s in layer), len(layer)))
        missing = universe.bit_count()
        shares["uncoveredTargets"].append(Fraction(missing, missing + (universe & ~rows[i]).bit_count()))

    def mae(values):
        return sum(abs(v - ref) for v, ref in zip(values, reference, strict=True)) / len(reference)

    errors = {name: mae(values) for name, values in shares.items()}
    # The eight pivots in this instance have identical ratios for every rule.
    assert all(len(set(v)) == 1 for v in [reference, *shares.values()])
    return {
        "pivots": pivots,
        "scope": "Exclude share before rounding, averaged over optional first pivots of one instance.",
        "reference": "exclude.minLeaves / (exclude.minLeaves + include.minLeaves)",
        "referenceShare": str(reference[0]),
        "excludeShares": {name: str(v[0]) for name, v in shares.items()},
        "meanAbsoluteError": {name: float(v) for name, v in errors.items()},
        "exactMeanAbsoluteError": {name: str(v) for name, v in errors.items()},
    }


def cover():
    case = read("cases/coverage.json")
    tests = case["tests"]
    assert len(tests) == len(case["labels"]) == 11  # Keep the exact study small.
    assert [t["id"] for t in tests] == list(range(len(tests)))
    rows = [sum(1 << j for j in set(t["hits"])) for t in tests]
    universe = (1 << len(case["labels"])) - 1
    root = (1 << len(rows)) - 1

    @cache
    def union(mask):
        out = 0
        for i in bits(mask):
            out |= rows[i]
        return out

    assert union(root) == universe
    best = min(m.bit_count() for m in range(root + 1) if union(m) == universe)
    assert best == read("session-cover.json")["snapshot"]["best"] == 6

    @cache
    def pack(remaining, allowed):
        """Maximum compatible label subset. Break ties in favor of the lowest label."""
        if not allowed:
            return 0
        first = allowed & -allowed
        rest = allowed ^ first
        # In the include case all labels co-covered with first are forbidden.
        # The exclude case enumerates every packing omitting first.
        compatible = rest
        for i in bits(remaining):
            if rows[i] & first:
                compatible &= ~rows[i]
        take = first | pack(remaining, compatible)
        skip = pack(remaining, rest)
        return max(take, skip, key=int.bit_count)

    def inspect(remaining, chosen):
        missing = universe & ~union(chosen)
        unreachable = missing & ~union(remaining)
        if unreachable:
            return {"direct": True, "unreachable": list(bits(unreachable)), "certificate": []}
        packed = pack(remaining, missing)
        assert packed & ~missing == 0
        assert all((rows[i] & packed).bit_count() <= 1 for i in bits(remaining))
        bound = chosen.bit_count() + packed.bit_count()
        return {"direct": bound >= best, "lowerBound": bound, "maxPacking": list(bits(packed))}

    def after_split(remaining, chosen, pivot):
        flag = 1 << pivot
        assert remaining & flag
        rest = remaining ^ flag
        return 1 + minimum(rest, chosen) + minimum(rest, chosen | flag)

    @cache
    def minimum(remaining, chosen):
        # With the incumbent fixed, child subproblems share no decisions.
        # An open parent must use one of these pivots, so this minimum is exact.
        if inspect(remaining, chosen)["direct"]:
            return 0
        return min(after_split(remaining, chosen, i) for i in bits(remaining))

    def describe(remaining, chosen):
        return {**counts(minimum(remaining, chosen)), **inspect(remaining, chosen)}

    original = describe(root, 0)
    first = {i: after_split(root, 0, i) for i in bits(root)}
    branches = []
    for i in bits(root):
        flag = 1 << i
        branches.append({
            "pivot": i,
            "exclude": describe(root ^ flag, 0),
            "include": describe(root ^ flag, flag),
            "totalIncludingSplit": counts(first[i]),
        })
    assert original["minSplits"] == first[0] == 6 and first[8] == 7
    return {
        "best": best,
        "rule": "Close if unreachable or chosen count plus maximum packing reaches best. "
                "Otherwise minimize 1 + exclude splits + include splits over all remaining tests.",
        "statesEvaluated": minimum.cache_info().currsize,
        "root": original,
        "optimalFirstPivots": [i for i, cost in first.items() if cost == original["minSplits"]],
        "firstSplits": branches,
        "rewardComparison": reward_comparison(branches, rows, universe, best),
    }


def clique():
    graph = read("cases/karate.json")
    vertices = set(range(graph["n"]))
    edges = {frozenset(edge) for edge in graph["edges"]}
    session = read("session-clique.json")
    candidate = session["snapshot"]["items"]
    best = session["snapshot"]["best"]
    assert best == len(candidate) == len(set(candidate)) == 5 and set(candidate) <= vertices
    assert all(frozenset(pair) in edges for pair in combinations(candidate, 2))

    def check(remaining, chosen_count, groups):
        left = set(remaining)
        for group in groups:
            assert group and len(set(group)) == len(group) and set(group) <= left
            assert all(frozenset(pair) not in edges for pair in combinations(group, 2))
            left.difference_update(group)
        bound = chosen_count + len(groups)
        assert not left and bound <= best
        return {**counts(0), "direct": True, "upperBound": bound, "groups": len(groups)}

    root, = [c["args"] for c in session["calls"]
             if c["name"] == "proof" and c["result"]["status"] == "accepted"]
    assert root["id"] == 1
    trial, = [t for t in read("experiment.json")["trials"] if t["task"] == "clique" and t["handoff"]]
    assert trial["best"] == best
    split, left, right = [s["action"] for s in trial["trace"]
                          if s["status"] == "accepted" and s["action"]["type"] != "candidate"]
    assert split == {"type": "split", "id": 1, "pivot": 33}
    assert left["type"] == right["type"] == "proof" and (left["id"], right["id"]) == (2, 3)
    rest = vertices - {33}
    neighbors = {v for v in rest if frozenset((v, 33)) in edges}
    return {
        "best": best,
        "rule": "Verify independent partitions from session-clique.json at the root and "
                "experiment.json after splitting on 33. No coloring search.",
        "root": check(vertices, 0, root["certificate"]),
        "firstSplits": [{
            "pivot": 33,
            "exclude": check(rest, 0, left["certificate"]),
            "include": check(neighbors, 1, right["certificate"]),
            "totalIncludingSplit": counts(1),
        }],
    }


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without -O to enable witness checks")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--save", action="store_true")
    args = parser.parse_args()
    result = {"scope": "Offline proof size at a fixed optimum. Each binary split adds one leaf.",
              "cover": cover(), "clique": clique()}
    output = json.dumps(result, indent=2) + "\n"
    if args.save:
        Path(__file__).with_suffix(".json").write_text(output, encoding="utf-8", newline="\n")
    print(output, end="")
