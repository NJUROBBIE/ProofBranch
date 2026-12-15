"""Validate the two local session logs offline. Receipt checks cover internal
consistency only: no RPC, signed transaction bytes or stored block headers."""
import sys
sys.dont_write_bytecode = True
import json
import re
from itertools import combinations
import audit

METHODS = {"candidate": ["commit", "candidate"], "split": ["split"], "proof": ["commit", "close"]}
FIELDS = {"candidate": {"items"}, "split": {"id", "pivot"}, "proof": {"id", "certificate"}}
ROLES = {"finder": {"observe", "candidate"}, "prover": {"observe", "advise", "split", "proof"}}


def advice(clique, result, live, best):
    # Check the mathematical bound even when the suggested proof is insufficient.
    branches = result["branches"]
    if best is None:
        assert not branches
        return
    assert sorted(b["id"] for b in branches) == sorted(live)
    for b in branches:
        remaining, chosen = live[b["id"]]
        if remaining:
            assert b["pivot"] in remaining
        cert = b["certificate"]
        infeasible = not clique and audit.targets - audit.covered(remaining | chosen)
        if infeasible:
            assert not cert and b["bound"] == "infeasible" and b["ok"] is True
        else:
            bound = len(chosen) + len(cert)
            audit.verify(clique, remaining, chosen, cert, bound)
            assert b["bound"] == bound and b["ok"] == (bound <= best if clique else bound >= best)


def check(task, data):
    clique = task == "clique"
    if clique:
        assert data["view"] == {"edges": audit.graph["edges"]}
        optimum = audit.largest(set(audit.neighbors))
    else:
        tests = [{k: t[k] for k in ("id", "name", "hits")} for t in audit.suite["tests"]]
        assert data["view"] == {"labels": audit.suite["labels"], "tests": tests}
        optimum = next(k for k in range(len(tests) + 1)
                       if any(audit.covered(c) == audit.targets for c in combinations(audit.tests, k)))
    assert data["mode"] == task
    live = {1: (set(audit.neighbors if clique else audit.tests), set())}
    block, next_id, best, gas = 1, 2, None, 0
    hashes, trace = set(), []
    for event in data["calls"]:
        role, name = event["role"], event["name"]
        args, result = event["args"], event["result"]
        assert name in ROLES[role] and live
        if name in ("observe", "advise"):
            assert args == {} and result["status"] == "open" and result["block"] == block
            assert result["best"] == best
            if name == "observe":
                assert sorted(result["open"]) == sorted(live)
            else:
                advice(clique, result, live, best)
            continue
        assert set(args) == FIELDS[name] and result["status"] == "accepted" and result["reason"] == name
        receipts = result["receipts"]
        assert [r["method"] for r in receipts] == METHODS[name]
        for r in receipts:
            block += 1  # One local automined transaction per block after deployment.
            assert r["block"] == block and type(r["gas"]) is int and r["gas"] > 0
            assert re.fullmatch(r"0x[0-9a-fA-F]{64}", r["hash"]) and r["hash"].lower() not in hashes
            hashes.add(r["hash"].lower())
            gas += r["gas"]
        trace.append(dict(actor=1 if role == "finder" else 2, openBefore=sorted(live),
                          status="accepted", action=dict(type=name, **args)))
        if name == "candidate":
            best = len(args["items"])
        else:
            remaining, chosen = live.pop(args["id"])
            if name == "split":
                v = args["pivot"]
                assert v in remaining
                rest = remaining - {v}
                live[next_id] = (rest, chosen)
                live[next_id + 1] = (rest & audit.neighbors[v] if clique else rest, chosen | {v})
                next_id += 2

    final = data["snapshot"]
    assert not live and final["status"] == "solved" and not final["branches"]
    assert final["name"] == task and final["maximize"] == clique and final["best"] == best == optimum
    assert final["block"] == block <= final["deadline"] == 501 and len(data["credits"]) == 2
    splits = (next_id - 2) // 2
    replay = dict(task=task, handoff=False, trace=trace, best=best, items=final["items"],
                  credits=[0, *data["credits"], 0, 0], splits=splits, closes=splits + 1)
    audit.replay(replay, optimum)  # Recompute all accepted witnesses, branches and credit balances.
    return dict(task=task, best=best, actions=len(trace), splits=splits, closes=splits+1,
                receipts=len(hashes), gasExcludingDeployment=gas, credits=data["credits"])


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without -O to enable audit assertions")
    for mode in ("clique", "cover"):
        print(json.dumps(check(mode, audit.read(f"session-{mode}.json"))))
