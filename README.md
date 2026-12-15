# ProofBranch

**面向多智能体的最优性证明与链上结算**

一个智能体找出可行解，另一个智能体用可验证的证书排除更好的解。Solidity 合约负责管理分支、检查证明和结算奖励。项目包含两个可运行案例、原协议及三种对照方案。

[论文 PDF](docs/ProofBranch-study.pdf) · [可编辑 Word 版](docs/ProofBranch-study.docx) · [39 组实验明细](study/comparison.csv) · [复现实验](study/README.md)

## 主要结果

| 案例 | 最优解 | 两账户全程 gas 变化 | 五账户全程 gas 变化 |
| --- | --- | ---: | ---: |
| 校园借阅回归测试精简 | 11 条中保留 6 条 | −35.3% | −23.6% |
| Zachary 网络最大团 | 5 个顶点 | +17.9% | +17.7% |

表中比较原协议与子树打包、按改进量和剩余规模分奖的组合方案。全程包含部署和全部提现。五账户组使用固定程序策略。最大团的根节点可以直接关闭，增加的部署开销超过了验证节省。结果仅适用于这两个本地 EVM 实例。

## 课程实验

本版保留原实验。新增的[多分支成本与贡献分奖对照实验](study/README.md)包含四种方案、五账户对照、故障测试和独立核算。进入本目录后执行 `python -B study/summary.py` 可离线复核，完成下文安装后用 `npm.cmd run study` 重跑新增链上实验。

这个原型把“已经找到可行解”和“已经证明没有更好的解”分成两项可独立完成的工作。求解 Agent 交出具体集合，证明 Agent 提交上界或下界证书。只有全部分支都被有效证书关闭，合约才会确认最优并记入候选奖励。两类 Agent 共用一个本地 EVM 任务，任何参与者都可以在链上继续未完成的分支。

## 最快的核验途径

在解压后的 proofbranch 目录打开终端。只核验已有数据可使用 Python 3.10 或更新版本，无需安装第三方库。请保留断言。

```powershell
python -B audit.py
python -B check_sessions.py
```

第一条命令重放程序策略的四组实验，检查最优值、分支和记账，并在 SQLite 注入 17 次重复结算。第二条检查两份真实 Agent 工具记录，重建候选、分支和奖励，核对回执顺序。只能检查归档内部一致性，不能从离线 JSON 证明交易的网络来源。两项任务的最优值应为 5 和 6。

## 从源码运行

已用 Windows、Node.js 24.19.0 与 npm 11.17.0 测试。首次安装需要联网。以下命令在 PowerShell 运行，其他系统可将 npm.cmd 改为 npm。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd test
```

测试依次运行四个脚本，不需要钱包、模型接口或远程节点。Ganache 如提示 µWS 二进制不兼容会退回 Node.js 实现。每次新建本地链，账户、随机盐、哈希和实际 gas 可能变化。主测试以断言验证结果，不覆盖随附记录。

| 脚本 | 作用 | 对应记录 |
| --- | --- | --- |
| cases/loan.cjs | 执行 11 个断言用例，核对覆盖矩阵，分别穷举测试子集和目标子集 | cases/coverage.json |
| experiment.cjs | 程序策略各运行常规与接力场景，共四次 | experiment.json |
| verification.cjs | 检查无效候选、证书、重复消费、超时退款和领取 | verification.json |
| payout.cjs | 部署后锁定出资账户，在新链上重放归档中的写动作，两个参与者各自提现 | payout.json |
| audit.py | Python 枚举与单写入者 SQLite 重放 | audit.json |
| check_sessions.py | 审查两次 Agent 会话的读写、证书与余额 | session-clique.json 和 session-cover.json |

前五个脚本单独运行时可加 `--save` 更新对应记录。请在副本中操作。若重生成程序实验，再运行 `python -B audit.py --save`。归档的两次端到端 Agent 会话和四次程序实验相互独立。测试集有 24 组并列最优解，二者输出的编号可以不同。

## 让两个 Agent 现场操作

在同一台电脑打开会话。以下命令二选一。默认只在回环地址监听，成功后约 10 秒退出，最长 10 分钟。加 `--save` 会在求解成功时覆盖相应的会话记录。

```powershell
node session.cjs --clique
node session.cjs
```

启动器打印两行临时句柄。只把 finder 行的值给求解 Agent，把 prover 行的值给证明 Agent。分别在两个终端将各自的值存入 `$h`（仅端口和斜线后的随机串）。可按下列方式查询工具定义和当前问题。

```powershell
$h = Read-Host '粘贴当前角色的临时句柄'
node call.cjs $h list
node call.cjs $h observe
```

给求解 Agent 的任务为“只通过 observe 读取实例，允许在本地计算，提交你找到的可行集合。最大团要尽量大，测试覆盖要尽量小。不要读取历史答案。”给证明 Agent 的任务为“查看当前解，判断各分支能否排除严格改进。可以调用 advise 做确定性计算。提交证书，必要时拆分，再读取最新状态，直到 solved。若还没有候选则稍后重试。”

以下是最大团实例的手工演示。首行由 finder 运行，其余由 prover 在自己的终端运行。用自己的 `$h`。若发生竞争，重新 observe 并按新分支编号操作。

```powershell
'{"items":[0,1,2,3,7]}' | node call.cjs $h candidate
node call.cjs $h advise
'{"id":1,"certificate":[[2,6,10,12,17,25,33],[4,7,9,13,16,27,32],[0,14,20,24,26,28,30],[1,5,8,11,18,22,29],[3,15,19,21,23,31]]}' | node call.cjs $h proof
```

测试集案例中，候选是测试编号数组，证明是尚未覆盖的目标编号数组。只要尚有某个目标连全部剩余测试都无法覆盖，就可用空数组证明该分支不可行。拆分命令的参数示例为 `{"id":1,"pivot":0}`。项目和目标从 0 编号，分支从 1 编号。工具接口是本地 JSON 命令，角色限制由演示服务提供，合约面向所有地址开放。

## 复用方式与边界

- `client.cjs` 的 `createClient` 提供 observe、submit、step。接力者依赖完整事件历史和可读合约状态，不用上一位的聊天记录。实验用法见 experiment.cjs。
- 新增同类数据可在 `adapters.cjs` 调用 clique 或 cover。新增问题类型需要同时定义链下搜索、证书编码、分支更新与链上验证。审核分支是否无遗漏，检查每个证书能否排除严格改进。不能只改任务描述。
- `contracts/ProofBoard.sol` 是以太坊虚拟机上的应用合约。分支是可消费一次的待证子问题。完全二叉拆分后，每个叶子必须关闭。候选与证明需先提交承诺，下一块起才可揭示。分支无预约，可能被其他人抢先拆分。
- 每个实例支持 2 到 64 个项目，覆盖目标最多 64 个。分支奖金不足 2 个最小单位便不能再拆分。期限、链下搜索、事件查询成本和参与者退出都可能阻止任务完成。输入矩阵的真实性要由任务发布方或外部数据流程负责。
- 仅用于本机教学。1,048,576 个测试 wei 用于检查账目守恒。两次重放中的提现手续费均高于演示奖励。未做合约安全审计、开放网络性能测试或激励相容性证明。不要接入真实资金。

## 案例来源

最大团使用 [NetworkX 3.4.2 的 Zachary 俱乐部数据](https://raw.githubusercontent.com/networkx/networkx/networkx-3.4.2/networkx/generators/social.py)，去权、从 0 编号。来源和源文件校验值保存在 cases/karate.json，许可见 cases/NETWORKX-LICENSE.txt。借阅规则、用例与预期结果均为自拟教学数据，覆盖目标是 11 个指定结果。目标覆盖相同不保证故障检出能力相同。
