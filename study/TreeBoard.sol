// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice A finite subset problem. One bit per item, indexed from zero.
/// @dev A branch describes solutions containing chosen and optionally some
/// of remaining. A certificate must rule out every strict improvement in it.
abstract contract TreeBoard {
    struct Node {
        // One storage slot. Nonzero level marks a live node (root = 1).
        uint64 remaining;
        uint64 chosen;
        uint120 prize;
        uint8 level;
    }
    struct Milestone { address actor; uint8 progress; }
    Milestone[] public earlier;
    uint256 public immutable forced;
    uint256 public immutable compulsory;
    event Award(address indexed recipient, uint256 amount);
    function weighted() public pure virtual returns (bool) { return false; }
    // Only the Work contracts use the residual-size rule.
    function residual() public pure virtual returns (bool) { return false; }

    address public immutable sponsor;
    uint256 public immutable n;
    uint256 public immutable universe;
    bool public immutable maximize;
    uint256 public immutable deadline;
    uint256[] public rows;

    bool public hasCandidate;
    uint256 public best;
    uint256 public bestMask;
    address public leader;
    bool public solved;
    bool public expired;
    uint256 public escrow; // not yet credited to anyone
    uint256 public openCount = 1;
    uint256 public nextId = 2;
    mapping(uint256 => Node) public nodes;
    mapping(address => uint256) public credits;
    mapping(address => mapping(bytes32 => uint256)) public unlockAt;
    bool private withdrawing;

    event Committed(address indexed by, bytes32 indexed digest);
    event Candidate(address indexed by, uint256 mask, uint256 score);
    event Split(uint256 indexed id, uint256 pivot, uint256 left, uint256 right);
    event Closed(uint256 indexed id, address indexed by, uint256 prize);
    event Solved(address indexed leader, uint256 mask, uint256 score, uint256 prize);
    event Expired(address indexed sponsor, uint256 refund);
    event Withdrawn(address indexed by, uint256 amount);

    constructor(uint256[] memory data, uint256 target, uint256 lifetime, bool higher) payable {
        require(data.length >= 2 && data.length <= 64, "row count");
        require(msg.value >= 2 && msg.value <= type(uint120).max && lifetime > 0, "funding or lifetime");
        n = data.length;
        rows = data;
        universe = target;
        maximize = higher;
        deadline = block.number + lifetime;
        sponsor = msg.sender;
        escrow = msg.value;
        nodes[1] = Node(uint64((1 << n) - 1), 0, uint120(msg.value / 2), 1);
        // A target hit by a single row makes that test indispensable.
        uint256 required;
        if (weighted() && !higher) {
            uint256 once;
            uint256 multiple;
            for (uint256 i; i < n; ++i) {
                multiple |= once & data[i];
                once |= data[i];
            }
            for (uint256 i; i < n; ++i) {
                if ((data[i] & ~multiple) != 0) required |= 1 << i;
            }
        }
        forced = required;
        compulsory = _count(required);
    }

    modifier active() {
        require(!solved && !expired && block.number <= deadline, "not active");
        _;
    }

    // kind 1 binds a global candidate at id 0, kind 2 a certificate for one node.
    function digestOf(uint8 kind, uint256 id, uint256[] memory values, bytes32 salt)
        public view returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, address(this), msg.sender, kind, id, values, salt));
    }

    function commit(bytes32 digest) external active {
        require(unlockAt[msg.sender][digest] == 0, "already committed");
        unlockAt[msg.sender][digest] = block.number + 1;
        emit Committed(msg.sender, digest);
    }

    function _consume(bytes32 digest) private {
        uint256 start = unlockAt[msg.sender][digest];
        require(start != 0 && block.number >= start, "missing or fresh commitment");
        delete unlockAt[msg.sender][digest];
    }

    function candidate(uint256 mask, bytes32 salt) external active {
        require(mask != 0 && mask >> n == 0, "candidate range");
        uint256 score = _count(mask);
        require(!hasCandidate || (maximize ? score > best : score < best), "no improvement");
        uint256[] memory values = new uint256[](1);
        values[0] = mask;
        _consume(digestOf(1, 0, values, salt));
        _checkCandidate(mask);
        if (weighted() && hasCandidate) {
            earlier.push(Milestone(leader, uint8(_progress(best))));
        }
        hasCandidate = true;
        best = score;
        bestMask = mask;
        leader = msg.sender;
        emit Candidate(msg.sender, mask, score);
    }

    function _progress(uint256 k) internal view returns (uint256) {
        return maximize ? k - 1 : n - k;
    }

    // Fix a local share at the time of this public split. Observe the actual
    // incumbent, never the hidden optimum. The denominator counts undecided
    // explicit bits, including those already ruled out by graph adjacency.
    function _right(Node memory p, uint256 pivot) private view returns (uint256) {
        if (!weighted()) return p.prize - p.prize / 2;
        require(hasCandidate, "candidate first");
        require((forced & (1 << pivot)) == 0, "compulsory pivot");
        if (residual()) {
            // Count the objects still under scrutiny, once per branch. The
            // covered targets depend only on the public input and chosen set.
            uint256 left;
            uint256 right;
            if (maximize) {
                uint256 rest = p.remaining ^ (1 << pivot);
                left = _count(rest);
                right = _count(_include(rest, pivot));
            } else {
                uint256 missing = universe;
                for (uint256 i; uint256(p.chosen) >> i != 0; ++i) {
                    if ((p.chosen & (1 << i)) != 0) missing &= ~rows[i];
                }
                left = _count(missing);
                right = _count(missing & ~rows[pivot]);
            }
            require(left != 0 && right != 0, "degenerate split");
            return uint256(p.prize) * right / (left + right);
        }
        uint256 q = n - compulsory - (p.level - 1);
        uint256 t = maximize ? best + 1 : best - 1;
        uint256 fixedBits = compulsory + _count(p.chosen);
        require(t > fixedBits && t - fixedBits < q, "degenerate split");
        return uint256(p.prize) * (t - fixedBits) / q;
    }

    function split(uint256 id, uint256 pivot) external active {
        Node memory p = nodes[id];
        uint256 bit = 1 << pivot;
        require(p.level != 0 && (p.remaining & bit) != 0, "invalid split");
        uint256 right = _right(p, pivot);
        require(right > 0 && right < p.prize, "prize too small");
        delete nodes[id];
        uint256 left = nextId;
        nextId += 2;
        uint64 rest = p.remaining ^ uint64(bit);
        nodes[left] = Node(rest, p.chosen, p.prize - uint120(right), p.level + 1);
        nodes[left+1] = Node(uint64(_include(rest, pivot)), p.chosen | uint64(bit),
                             uint120(right), p.level + 1);
        ++openCount;
        emit Split(id, pivot, left, left + 1);
    }

    // Preorder. Words 0..64 introduce a leaf with that many certificate
    // words. Words 128..191 introduce a split followed by BOTH descendants.
    // This recursion only verifies a single author's evidence. No external
    // calls, intermediate storage, credits or new public branch IDs.
    function _walk(uint256 rem, uint256 chosen, uint256[] calldata tape,
                   uint256 at, uint256 depth) private view returns (uint256) {
        require(at < tape.length && depth <= 16, "incomplete or deep");
        uint256 op = tape[at++];
        if (op <= 64) {
            require(at + op <= tape.length, "short proof");
            _checkProof(rem, chosen, tape[at:at+op]);
            return at + op;
        }
        require(op >= 128 && op < 192, "bad opcode");
        uint256 v = op - 128;
        uint256 bit = 1 << v;
        require((rem & bit) != 0, "bad pivot");
        rem ^= bit;
        at = _walk(rem, chosen, tape, at, depth + 1);
        return _walk(_include(rem,v), chosen | bit, tape, at, depth + 1);
    }

    function _award(uint256 pool) private {
        uint256 paid;
        if (weighted() && earlier.length > 0) {
            // The first accepted value can equal the trivial baseline.
            // Strict progress afterwards guarantees the denominator is positive.
            uint256 total = _progress(best);
            for (uint256 i; i < earlier.length; ++i) {
                Milestone memory m = earlier[i];
                uint256 cumulative = pool * m.progress / total;
                credits[m.actor] += cumulative - paid;
                emit Award(m.actor, cumulative - paid);
                paid = cumulative;
            }
        }
        credits[leader] += pool - paid;
        emit Award(leader, pool - paid);
        emit Solved(leader, bestMask, best, pool - paid);
    }

    function close(uint256 id, uint256[] calldata tape, bytes32 salt) external active {
        Node memory p = nodes[id];
        require(hasCandidate && p.level != 0, "not open");
        _consume(digestOf(2, id, tape, salt));
        require(_walk(p.remaining, p.chosen, tape, 0, 0) == tape.length, "trailing data");
        delete nodes[id];
        --openCount;
        escrow -= p.prize;
        credits[msg.sender] += p.prize;
        emit Closed(id, msg.sender, p.prize);
        if (openCount == 0) {
            solved = true;
            uint256 pool = escrow;
            escrow = 0;
            _award(pool);
        }
    }

    function expire() external {
        require(!solved && !expired && block.number > deadline, "cannot expire");
        expired = true;
        uint256 refund = escrow;
        escrow = 0;
        credits[sponsor] += refund;
        emit Expired(sponsor, refund);
    }

    function withdraw() external {
        uint256 amount = credits[msg.sender];
        require(!withdrawing && amount != 0, "cannot withdraw");
        withdrawing = true;
        credits[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        require(ok, "withdraw failed");
        withdrawing = false;
        emit Withdrawn(msg.sender, amount);
    }

    function _count(uint256 bits) internal pure returns (uint256 total) {
        while (bits != 0) {
            bits &= bits - 1;
            ++total;
        }
    }

    function _checkCandidate(uint256 mask) internal view virtual;
    function _include(uint256 rest, uint256 pivot) internal view virtual returns (uint256);
    function _checkProof(uint256 remaining, uint256 chosen, uint256[] calldata proof)
        internal view virtual;
}

/// @notice Maximize clique size on a simple undirected graph.
contract BundleClique is TreeBoard {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable TreeBoard(data, target, lifetime, true)
    {
        require(target == 0, "clique target must be zero");
        for (uint256 i; i < n; ++i) {
            require(data[i] >> n == 0 && (data[i] & (1 << i)) == 0, "invalid adjacency");
            for (uint256 j; j < i; ++j) {
                require(((data[i] >> j) & 1) == ((data[j] >> i) & 1), "asymmetric graph");
            }
        }
    }

    function _checkCandidate(uint256 mask) internal view override {
        for (uint256 i; i < n; ++i) {
            uint256 bit = 1 << i;
            if ((mask & bit) != 0) require((rows[i] & mask) == (mask ^ bit), "not a clique");
        }
    }

    function _include(uint256 rest, uint256 pivot) internal view override returns (uint256) {
        return rest & rows[pivot]; // Only neighbors can extend the clique.
    }

    // Each independent group contributes at most one vertex to any extension.
    function _checkProof(uint256 remaining, uint256 chosen, uint256[] calldata proof)
        internal view override
    {
        require(_count(chosen) + proof.length <= best, "bound too high");
        for (uint256 j; j < proof.length; ++j) {
            uint256 group = proof[j];
            require(group != 0 && (group & remaining) == group, "invalid group");
            for (uint256 i; group >> i != 0; ++i) {
                if ((group & (1 << i)) != 0) require((rows[i] & group) == 0, "group has edge");
            }
            remaining ^= group;
        }
        require(remaining == 0, "incomplete partition");
    }
}

/// @notice Minimize the number of tests covering all required targets.
contract BundleCover is TreeBoard {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable TreeBoard(data, target, lifetime, false)
    {
        require(target != 0 && target >> 64 == 0, "target range");
        uint256 available;
        for (uint256 i; i < n; ++i) {
            require((data[i] & ~target) == 0, "unknown target");
            available |= data[i];
        }
        require(available == target, "infeasible instance");
    }

    function _covered(uint256 mask) private view returns (uint256 covered) {
        for (uint256 i; mask >> i != 0; ++i) {
            if ((mask & (1 << i)) != 0) covered |= rows[i];
        }
    }

    function _checkCandidate(uint256 mask) internal view override {
        require(_covered(mask) == universe, "missing target");
    }

    function _include(uint256 rest, uint256) internal pure override returns (uint256) {
        return rest;
    }

    // A packing consists of uncovered targets that no remaining test can hit
    // in pairs. Each packed target therefore needs a different additional test.
    function _checkProof(uint256 remaining, uint256 chosen, uint256[] calldata proof)
        internal view override
    {
        require(proof.length == 1, "one target mask required");
        uint256 packed = proof[0];
        uint256 missing = universe & ~_covered(chosen);
        require((packed & ~missing) == 0, "invalid target packing");
        if (packed == 0 && (missing & ~_covered(remaining)) != 0) return; // infeasible
        require(_count(chosen) + _count(packed) >= best, "bound too low");
        for (uint256 i; remaining >> i != 0; ++i) {
            if ((remaining & (1 << i)) == 0) continue;
            uint256 hits = rows[i] & packed;
            require(hits == 0 || (hits & (hits - 1)) == 0, "test hits multiple targets");
        }
    }
}


contract WeightedClique is BundleClique {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable BundleClique(data, target, lifetime) {}
    function weighted() public pure override returns (bool) { return true; }
}

contract WeightedCover is BundleCover {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable BundleCover(data, target, lifetime) {}
    function weighted() public pure override returns (bool) { return true; }
}

contract WorkClique is WeightedClique {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable WeightedClique(data, target, lifetime) {}
    function residual() public pure override returns (bool) { return true; }
}

contract WorkCover is WeightedCover {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable WeightedCover(data, target, lifetime) {}
    function residual() public pure override returns (bool) { return true; }
}
