// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice A finite subset problem. One bit per item, indexed from zero.
/// @dev A branch describes solutions containing chosen and optionally some
/// of remaining. A certificate must rule out every strict improvement in it.
abstract contract ProofBoard {
    struct Node {
        uint256 remaining;
        uint256 chosen;
        uint256 prize;
        bool live;
    }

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
        require(msg.value >= 2 && lifetime > 0, "funding or lifetime");
        n = data.length;
        rows = data;
        universe = target;
        maximize = higher;
        deadline = block.number + lifetime;
        sponsor = msg.sender;
        escrow = msg.value;
        nodes[1] = Node((1 << n) - 1, 0, msg.value / 2, true);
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
        hasCandidate = true;
        best = score;
        bestMask = mask;
        leader = msg.sender;
        emit Candidate(msg.sender, mask, score);
    }

    function split(uint256 id, uint256 pivot) external active {
        Node storage p = nodes[id];
        require(p.live && pivot < n && (p.remaining & (1 << pivot)) != 0, "invalid split");
        require(p.prize >= 2, "prize too small");
        p.live = false;
        uint256 left = nextId;
        nextId += 2;
        uint256 rest = p.remaining ^ (1 << pivot);
        uint256 half = p.prize / 2;
        nodes[left] = Node(rest, p.chosen, half, true);
        nodes[left + 1] = Node(_include(rest, pivot), p.chosen | (1 << pivot), p.prize - half, true);
        ++openCount;
        emit Split(id, pivot, left, left + 1);
    }

    function close(uint256 id, uint256[] calldata proof, bytes32 salt) external active {
        Node storage p = nodes[id];
        require(hasCandidate, "no candidate");
        require(p.live, "not live");
        _consume(digestOf(2, id, proof, salt));
        _checkProof(p.remaining, p.chosen, proof);
        p.live = false;
        --openCount;
        escrow -= p.prize;
        credits[msg.sender] += p.prize;
        emit Closed(id, msg.sender, p.prize);
        if (openCount == 0) {
            solved = true;
            uint256 award = escrow;
            escrow = 0;
            credits[leader] += award;
            emit Solved(leader, bestMask, best, award);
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
contract CliqueBoard is ProofBoard {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable ProofBoard(data, target, lifetime, true)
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
contract CoverBoard is ProofBoard {
    constructor(uint256[] memory data, uint256 target, uint256 lifetime)
        payable ProofBoard(data, target, lifetime, false)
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
