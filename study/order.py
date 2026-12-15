"""Offline arrival-order sensitivity for the two recorded teams.

Only the archived ordering is checked against the weighted EVM runs. Other
orders keep each candidate fixed, skip stale arrivals and assume completion.
"""
from fractions import Fraction
from itertools import permutations
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
POOL = 524288
ACTORS = (1, 2, 3)


def settle(arrivals, total):
    """Arrivals pair an actor with progress from the task baseline."""
    paid = [0, 0, 0]
    marginal = [0, 0, 0]
    accepted, increments = [], []
    best = 0
    for actor, progress in arrivals:
        if progress <= best:
            continue
        amount = POOL * progress // total - POOL * best // total
        paid[actor - 1] += amount
        marginal[actor - 1] += progress - best
        accepted.append(actor)
        increments.append(amount)
        best = progress
    assert best == total and sum(marginal) == total and sum(paid) == POOL
    return dict(accepted=accepted, increments=increments, paid=paid, marginal=marginal)


def analyze(case, runs):
    name = case["name"]
    baseline, direction = {"clique": (1, 1), "cover": (11, -1)}[case["mode"]]
    actors = tuple(f["actor"] for f in case["finders"])
    assert actors == ACTORS
    scores = [len(f["items"]) for f in case["finders"]]
    progress = [direction * (score - baseline) for score in scores]
    assert 0 < progress[0] < progress[1] < progress[2]
    total = progress[-1]
    orders = []
    for order in permutations(actors):
        result = settle([(a, progress[a - 1]) for a in order], total)
        orders.append(dict(order=list(order), **result))
    assert len(orders) == 6
    recorded = [r for r in runs if r["name"] == name and r["variant"] == "weighted"]
    assert recorded
    for run in recorded:
        assert int(run["best"]) == scores[-1]
        assert [int(run["credits"][a]) for a in actors] == orders[0]["paid"]

    # v(S) = pool * max(progress of members of S, 0) / total.
    # Average the exact marginal gains first, without flooring each milestone.
    summary = []
    for i, actor in enumerate(actors):
        paid = [r["paid"][i] for r in orders]
        mean = Fraction(sum(paid), len(orders))
        gain = Fraction(sum(r["marginal"][i] for r in orders), len(orders))
        shapley = POOL * gain / total
        summary.append(dict(actor=actor, fixedPaid=paid[0], meanPaid=str(mean),
                            minPaid=min(paid), maxPaid=max(paid),
                            meanProgress=str(gain), shapleyUnrounded=str(shapley)))
    for key in ("meanPaid", "shapleyUnrounded"):
        assert sum(Fraction(row[key]) for row in summary) == POOL

    # Hold actor 3's last arrival constant. Actor 2 can either submit its own
    # score directly or first submit the weaker score under the same identity.
    direct = settle([(2, progress[1]), (3, total)], total)
    split = settle([(2, progress[0]), (2, progress[1]), (3, total)], total)
    assert direct["paid"] == split["paid"]
    example = dict(actor=2, followingActor=3, followingScore=scores[2],
                   directScores=scores[1:2], splitScores=scores[:2],
                   directPaid=direct["paid"][1], splitPayments=split["increments"][:2],
                   splitPaid=split["paid"][1], extraPaid=split["paid"][1] - direct["paid"][1])
    return dict(name=name, baseline=baseline, scores=scores, progress=progress, orders=orders,
                byActor=summary, consecutiveSubmissions=example)


def report(data):
    names = ("team-clique", "team-cover")
    cases = {s["name"]: s for s in data["scenarios"]}
    return dict(source="results.json", scope="Offline finder payouts on completion, before fees",
                pool=POOL, unit="test wei", actorOrder=list(ACTORS),
                note=("Orders are equiprobable. Paid and marginal arrays follow actorOrder. "
                      "Increments follow accepted order. Means are exact rational strings. "
                      "Only the first order per team is matched to archived weighted runs."),
                scenarios=[analyze(cases[n], data["runs"]) for n in names])


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without -O to enable checks")
    data = json.loads((HERE / "results.json").read_text(encoding="utf-8"))
    result = report(data)
    output = HERE / "order.json"
    if "--save" in sys.argv:
        output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    else:
        assert result == json.loads(output.read_text(encoding="utf-8"))
    for scenario in result["scenarios"]:
        print(json.dumps({k: v for k, v in scenario.items() if k != "orders"}))
