# ProofBranch 上手指南

[项目首页](README.md) · [实验设计](study/README.md) · [论文 PDF](docs/ProofBranch-study.pdf) · [Word 版](docs/ProofBranch-study.docx)

在仓库根目录运行命令。本地链已用 Node.js 24 和 npm 11 测试。只想核对现有结果，用 Python 3.10+ 直接看第 3 节。不需要钱包、模型 API 或远程节点。仅使用本地测试账户，请勿接入真实资金。

## 1. 跑通两个案例

```sh
git clone https://github.com/NJUROBBIE/ProofBranch.git
cd ProofBranch
npm ci --ignore-scripts --no-audit --no-fund
npm run demo
```

已克隆的用户从第三行开始。Windows PowerShell 若限制 npm 脚本，可将 `npm` 换成 `npm.cmd`。Node.js 24 上 Ganache 可能提示 µWS 不兼容，随后会自动改用 JavaScript 实现。

演示用固定程序策略各跑一次常规和接力场景，输出四行 JSON。检查 `best` 和 `handoff` 即可。

| 任务 | 预期结果 | 证明方式 |
| --- | --- | --- |
| `clique` | 最大团有 5 个顶点 | 用五个独立集证明团最多有五个顶点 |
| `cover` | 最少 6 条测试覆盖 11 个目标 | 拆分六次，验证七个叶子，排除更小的解 |

`handoff: true` 表示另一账户先拆分再退出。旧请求返回 `stale` 属于预期行为，新客户端会接手，最优值应保持不变。

## 2. 接入两个 Agent

本地会话使用[基础合约](contracts/ProofBoard.sol)。启动器提供 JSON 工具和测试账户，模型或 Agent 由你选择。要复现子树打包和贡献分奖，请直接看第 3 节。

**启动会话**　运行 `node session.cjs --clique` 体验最大团，或运行 `node session.cjs` 体验测试集精简。保持这个终端运行。它会打印 `finder` 和 `prover` 两行，各自后面是一个临时句柄。只把对应角色的句柄交给该 Agent。

**发现工具**　在另两个 PowerShell 终端中各执行一次下列命令。句柄只包含端口、斜线和随机串，不含角色名。

```powershell
$h = Read-Host '粘贴本角色的临时句柄'
node call.cjs $h list
node call.cjs $h observe
```

**分配任务**　让 Agent 通过 `node call.cjs <句柄> <工具名>` 调用工具，写操作把一个 JSON 对象送入标准输入。顶点、用例与目标从 0 编号，根分支编号为 1。

| 角色 | 可以直接交给 Agent 的任务 |
| --- | --- |
| 求解者 `finder` | 从 `observe` 的 `view` 读取实例，自行计算可行集合。最大团尽量大，测试集尽量小。用 `candidate` 提交编号数组。只提交严格改进的解。 |
| 证明者 `prover` | 等待 `best` 有值，再调用 `advise`。若分支的 `ok` 为真，用 `proof` 提交其 `id` 和 `certificate`。否则可用 `split` 提交 `id` 和 `pivot`。每次写入后刷新状态，直到 `solved`。 |

### 手工验证一次最大团

在刚启动的 `--clique` 会话中，先在求解者终端提交五个两两相邻的顶点。

```powershell
'{"items":[0,1,2,3,7]}' | node call.cjs $h candidate
```

看到 `accepted` 后，在证明者终端获取本地算法建议并提交根分支证书。

```powershell
$reply = node call.cjs $h advise | ConvertFrom-Json
$b = $reply.branches[0]
if ($b.ok) {
    @{ id = $b.id; certificate = $b.certificate } |
        ConvertTo-Json -Depth 8 -Compress | node call.cjs $h proof
}
```

启动终端出现 `SOLVED 5` 即完成。会话只监听本机，完成后约 10 秒关闭，最长运行 10 分钟。若返回 `stale`，重新 `observe`，不要照旧重发。默认不会覆盖记录，`--save` 会改写同名归档。

## 3. 复现实验或改代码

| 目的 | 命令或入口 |
| --- | --- |
| 只核对归档，无需 npm | `python -B study/summary.py` 检查 39 组配置、630 条回执和 12 种提交顺序 |
| 检查双 Agent 日志与数据库对照 | `python -B check_sessions.py` 和 `python -B audit.py` |
| 运行原协议测试 | `npm test` 检查案例、接力、无效证书、退款与提现 |
| 重跑成本和分奖对照 | `npm run study`，口径见[实验说明](study/README.md)，结果见[对照表](study/comparison.csv) |
| 接入新的求解策略 | [client.cjs](client.cjs) 提供 `observe`、`submit`、`step`，用法见 [experiment.cjs](experiment.cjs) |
| 修改批量验证或分奖 | [子树编码](study/codec.cjs) · [扩展合约](study/TreeBoard.sol) · [运行入口](study/run.cjs) |

离线核验检查归档内部一致性。五账户实验使用程序策略。提交顺序影响收入，分支规模只能近似证明工作量。单包内任一证书错误会让整包回退。

最大团使用 [Zachary 俱乐部无权图](cases/karate.json)，来源为 NetworkX 3.4.2，见[数据许可](cases/NETWORKX-LICENSE.txt)。[借阅规则及测试](cases/loan.cjs)为自拟教学案例。保持这 11 个目标的覆盖不保证故障检出能力相同。
