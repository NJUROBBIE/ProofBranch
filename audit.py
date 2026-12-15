"""Offline certificate checks and single-writer SQLite replay. No transfers or timings."""
from itertools import combinations
from pathlib import Path
import json
import sqlite3
import sys

ROOT = Path(__file__).resolve().parent
FUND = 1_048_576


def read(name):
    return json.loads((ROOT / name).read_text(encoding="utf-8"))


graph = read("cases/karate.json")
neighbors = {v: set() for v in range(graph["n"])}
for u, v in graph["edges"]:
    neighbors[u].add(v)
    neighbors[v].add(u)
suite = read("cases/coverage.json")
tests = {t["id"]: set(t["hits"]) for t in suite["tests"]}
targets = set(range(len(suite["labels"])))


def covered(items):
    return set().union(*(tests[i] for i in items))


def largest(vertices):
    # Independently enumerate cliques in increasing vertex order, without coloring.
    return max((1 + largest({w for w in vertices & neighbors[v] if w > v})
                for v in vertices), default=0)


def verify(clique, left, chosen, cert, best):
    if clique:
        assert sorted(v for g in cert for v in g) == sorted(left)
        assert all(g and all(v not in neighbors[u] for u, v in combinations(g, 2)) for g in cert)
        assert len(chosen) + len(cert) <= best
    else:
        missing = targets - covered(chosen)
        packing = set(cert)
        assert len(packing) == len(cert) and packing <= missing
        assert all(len(tests[i] & packing) <= 1 for i in left)
        assert (not packing and missing - covered(left)) or len(chosen) + len(packing) >= best


def replay(trial, optimum):
    clique = trial["task"] == "clique"
    domain = set(neighbors if clique else tests)
    db = sqlite3.connect(":memory:")
    sql = db.execute
    db.executescript("""
        CREATE TABLE nodes(id INTEGER PRIMARY KEY, remaining TEXT, chosen TEXT, prize INTEGER);
        CREATE TABLE spent(id INTEGER PRIMARY KEY, actor INTEGER, reason TEXT);
        CREATE TABLE balances(actor INTEGER PRIMARY KEY, credit INTEGER);
        CREATE VIEW live AS SELECT id FROM nodes EXCEPT SELECT id FROM spent;
    """)
    db.executemany("INSERT INTO balances VALUES(?,0)", [(a,) for a in range(5)])

    def add(remaining, chosen, prize):
        sql("INSERT INTO nodes(remaining,chosen,prize) VALUES(?,?,?)",
            (json.dumps(sorted(remaining)), json.dumps(sorted(chosen)), prize))

    def credits():
        return [row[0] for row in sql("SELECT credit FROM balances ORDER BY actor")]

    def consume(node, actor, kind, award):
        sql("INSERT INTO spent VALUES(?,?,?)", (node, actor, kind))
        sql("UPDATE balances SET credit=credit+? WHERE actor=?", (award, actor))

    add(domain, set(), FUND // 2)
    db.commit()
    best = leader = items = None
    duplicates = splits = 0
    for event in trial["trace"]:
        live = sorted(i for i, in sql("SELECT id FROM live"))
        assert live and live == sorted(event["openBefore"]) and event["status"] == "accepted"
        a, actor = event["action"], event["actor"]
        kind = a["type"]
        if kind == "candidate":
            items = set(a["items"])
            assert items and items <= domain and len(items) == len(a["items"])
            if clique:
                assert all(v in neighbors[u] for u, v in combinations(items, 2))
                assert best is None or len(items) > best
            else:
                assert covered(items) == targets and (best is None or len(items) < best)
            best, leader = len(items), actor
            continue
        i = a["id"]
        assert i in live
        r, c, prize = sql("SELECT remaining,chosen,prize FROM nodes WHERE id=?", (i,)).fetchone()
        left, chosen = set(json.loads(r)), set(json.loads(c))
        if kind == "split":
            v = a["pivot"]
            assert v in left and prize >= 2
            left.remove(v)
            with db:
                consume(i, actor, kind, 0)
                add(left, chosen, prize // 2)
                add(left & neighbors[v] if clique else left, chosen | {v}, prize - prize // 2)
            splits += 1
            continue
        assert kind == "proof" and best is not None
        verify(clique, left, chosen, a["certificate"], best)
        with db:
            consume(i, actor, kind, prize)
            if not sql("SELECT 1 FROM live").fetchone():
                sql("UPDATE balances SET credit=credit+? WHERE actor=?", (FUND - FUND // 2, leader))
        before = credits()
        try:
            with db:
                consume(i, actor, kind, prize)
        except sqlite3.IntegrityError as exc:
            assert "UNIQUE constraint failed: spent.id" in str(exc) and before == credits()
            duplicates += 1
        else:
            raise AssertionError("duplicate payout accepted")
    assert not sql("SELECT 1 FROM live").fetchone()
    assert best == optimum == trial["best"] and sorted(items) == sorted(trial["items"])
    assert duplicates == trial["closes"] == splits + 1 and splits == trial["splits"]
    result = credits()
    db.close()
    assert sum(result) == FUND and result == trial["credits"]
    return dict(task=trial["task"], handoff=trial["handoff"], best=best, credits=result,
                actions=len(trial["trace"]), duplicatesRejected=duplicates)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without -O so audit assertions are enabled")
    data = read("experiment.json")
    optimum = {"clique": largest(set(neighbors)),
               "cover": next(k for k in range(len(tests) + 1)
                             if any(covered(c) == targets for c in combinations(tests, k)))}
    assert data["reference"] == optimum
    runs = [replay(t, optimum[t["task"]]) for t in data["trials"]]
    assert len(runs) == 4 and len({(r["task"], r["handoff"]) for r in runs}) == 4
    summary = dict(trials=len(runs), optimum=optimum, creditsMatch=True,
                   actions=sum(r["actions"] for r in runs),
                   duplicatesRejected=sum(r["duplicatesRejected"] for r in runs))
    if "--save" in sys.argv:
        report = dict(mode="Single-writer SQLite accounting replay only", summary=summary, trials=runs)
        (ROOT / "audit.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary))
