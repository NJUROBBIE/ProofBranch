"""Cross-check the supplied offline archives and reproduce the spreadsheet-friendly CSV."""
import csv
import io
import json
from pathlib import Path
import sys

if not __debug__:
    raise RuntimeError("Run without -O")
sys.dont_write_bytecode = True
import verify
import difficulty
import order

HERE = Path(__file__).resolve().parent

def load(file):
    return json.loads((HERE / (file + ".json")).read_text(encoding="utf-8"))

r = load("results")
audit = verify.check(r)
assert audit["runs"] == 39
d = load("difficulty")
assert d["cover"] == difficulty.cover() and d["clique"] == difficulty.clique()
o = order.report(r)
assert load("order") == o
arrivals = load("arrivals")["runs"]
expect = {(s["name"], tuple(row["order"])): row for s in o["scenarios"] for row in s["orders"]}
for x in arrivals:
    row = expect.pop((x["name"], tuple(x["order"])))
    assert x["accepted"] == row["accepted"] and x["credits"][1:4] == row["paid"]
    assert sum(x["credits"]) == 1048576 and all(a["ok"] for a in x["receipts"])
    assert [a["actor"] for a in x["receipts"] if a["method"] == "candidate"] == row["accepted"]
assert not expect
tests = load("stress")
assert [t["repeatedLeaves"] for t in tests["failures"]] == [1,1,3,7,7]
assert all(t["preservedLeaves"]+t["repeatedLeaves"] == 7 and not t["failure"]["ok"] for t in tests["failures"])
assert all(len(m["rejected"]) == 3 and not any(a["ok"] for a in m["rejected"]) and m["credits"][5]==0 for m in tests["mandatory"])
assert tests["timeout"]["credits"] == [695,0,0,0,306,0]
assert not tests["race"]["stale"]["ok"] and tests["race"]["credits"][4:]==[320399,203889]
assert len(tests["malformed"]["reverts"])==10
for s in r["sensitivity"]:
    assert min(s["execution"]) == s["min"] and max(s["execution"]) == s["max"] and len(s["execution"]) == 5
base = {x["name"]:x for x in r["runs"] if x["variant"]=="original"}
names = dict(clique="最大团",cover="测试集")
names.update({"team-clique":"最大团五方","team-cover":"测试集五方","forced-cover":"首拆必选测试8",
              "extra-clique":"最大团多拆一次","extra-cover":"测试集多拆一次"})
v = dict(original="原方案",bundle="子树验证与原分奖",weighted="组合数分奖",work="剩余规模分奖")
buf = io.StringIO(newline="")
writer = csv.writer(buf)
writer.writerow(["场景","合约策略","单包叶数上限","最优值","逻辑叶数","公开拆分","证明包数","部署至确认交易数","提现笔数",
    "执行gas","部署gas","至确认gas","含提现总gas","执行gas节省比例","总gas节省比例","最大单次关闭gas","执行调用数据字节",
    "求解1所得","求解2所得","求解3所得","证明1所得","证明2所得"])
for x in r["runs"]:
    b = base[x["name"]]
    saving = lambda k: f"{1-x[k]/b[k]:.2%}"
    writer.writerow([names[x["name"]],v[x["variant"]],x["cap"],x["best"],x["leaves"],x["publicSplits"],len(x["packets"]),
                     x["transactions"],x["withdrawals"],x["execution"],x["deployment"],x["throughSolve"],x["allGas"],
                     saving("execution"),saving("allGas"),x["maxClose"],x["inputBytes"],*x["credits"][1:]])
    if x["name"] in ("clique","cover","team-cover","team-clique") and x["variant"]=="work" and x["cap"]==x["leaves"]:
        print(x["name"],"execution gas saved",saving("execution"),"end-to-end gas saved",saving("allGas"))
out = HERE / "comparison.csv"
raw = buf.getvalue().encode("utf-8-sig")
if "--save" in sys.argv:
    out.write_bytes(raw)
else:
    assert out.read_bytes().decode("utf-8-sig").splitlines() == buf.getvalue().splitlines()
print("Verified",audit["runs"],"primary runs,",audit["receipts"],"receipts,",len(arrivals),"arrival orders and stress summaries.")
