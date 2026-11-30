// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. Testnet USDC on HSK Chain implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title AevumPayHSK
/// @author ModtDoctor Team
/// @notice Stablecoin (testnet USDC) invoice payments for humans and AI agents on
///         HSK Chain testnet — Track 2, HSK Chain Horizon Hackathon · Seoul.
///
///         Port of QDay Aevum Pay (Build 52676: invoices + agent registry with
///         spend limits + gasless EIP-3009 relayer + receipts), re-based from
///         Aevum tUSD8 to HSK testnet USDC (chain 133), PLUS the bonded-judge
///         escrow/dispute layer ported from TavernPay (Gnome Tavern Build 52721).
///
///      HOW IT WORKS
///      - Human: creates an invoice (amount in USDC, memo, due date, fixed judge)
///        and shares the link. Any buyer pays the EXACT amount, either with `pay`
///        (approve + call, buyer pays gas) or `payWithAuthorization` (buyer signs
///        EIP-3009 off-chain, anyone submits). The money is ESCROWED in this
///        contract — it does NOT go straight to the creator.
///      - Release: the payer confirms delivery (`confirmDelivery`), or the
///        creator claims after the 7-day release timeout (`claimRelease`).
///        The creator can also refund a paid invoice from escrow (`refund`).
///      - Dispute: either party opens a dispute (`openDispute`). The fixed
///        judge rules AND stakes a bond (`ruleDispute`, bond = max(amount/10,
///        0.1 USDC)). If either party appeals within 48h (`appeal`), the
///        judge's whole bond is slashed and split between payer and creator —
///        a wrong ruling costs the judge real money. If nobody appeals, the
///        ruling executes (`executeRuling`) and the judge gets the bond back
///        plus a 1% fee. If the judge never rules within 7 days, either party
///        can force a full refund (`resolveExpiredDispute`).
///      - AI agent: an owner registers an agent (`registerAgent`) with a
///        `spendLimit` and an `expiry`. The agent pays invoices on the owner's
///        behalf, but can never spend more than its limit, and the owner can
///        revoke it at any time (`revokeAgent`). Two agent payment paths:
///          1. `payAsAgent` — the agent itself calls; the contract pulls USDC
///             from the owner via `transferFrom` (owner's ERC-20 approval to
///             this contract, capped at the spend limit) into escrow.
///          2. `payAsAgentWithAuthorization` — gasless: the owner signs an
///             EIP-3009 `ReceiveWithAuthorization` off-chain and a relayer
///             submits it. Same on-chain limit / expiry / revoke checks apply.
///        The registry is ERC-8004-style in shape (name, agent address,
///        owner) and can migrate to the official registry later.
///
///      SAFETY INVARIANTS
///      - An invoice can be paid exactly once, for exactly its stored amount.
///      - An EIP-3009 signature is bound to one invoice via
///        `authorizationNonce(invoiceId) = keccak256(address(this), invoiceId)`.
///      - Agent payments check revoke + expiry + spend limit BEFORE any token movement.
///      - Escrow solvency: `token.balanceOf(address(this)) == escrowTotal + bondTotal`
///        at all times (checked by `solvencyOk()` and asserted in tests after
///        every state-changing step).
///      - Money-in == money-out on every settlement path (release, refund,
///        ruling execution, appeal slash, expired-dispute refund).
///      - No owner backdoor over anyone's funds: the contract only moves escrowed
///        funds along the state machine.
contract AevumPayHSK is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // -------------------------------------------------------------------------
    // Constants — dispute timing and economics (TavernPay-proven values)
    // -------------------------------------------------------------------------

    /// @notice Payee auto-claim window after payment; payer must dispute inside it.
    uint256 public constant RELEASE_TIMEOUT = 7 days;
    /// @notice After a ruling, either party may appeal inside this window.
    uint256 public constant APPEAL_WINDOW = 48 hours;
    /// @notice Judge must rule within this long of a dispute, else a forced refund.
    uint256 public constant DISPUTE_RULE_TIMEOUT = 7 days;
    /// @notice Judge bond floor (0.1 USDC, 6 decimals).
    uint256 public constant MIN_JUDGE_BOND = 100_000;
    /// @notice Judge fee on an executed ruling = amount / 100 (1%).
    uint256 public constant JUDGE_FEE_DIVISOR = 100;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    /// @notice Stored invoice status. `Expired` is never stored — see `statusOf`.
    enum Status {
        Open,
        Paid,
        Disputed,
        Released,
        Refunded,
        Cancelled,
        Expired
    }

    /// @notice Judge's ruling on a dispute. `None` = not ruled yet.
    enum Ruling {
        None,
        Release,
        Refund
    }

    struct Invoice {
        address creator;
        address payer;
        address agent; // agent address if paid by an agent, else address(0)
        uint256 amount;
        uint64 dueAt; // 0 = no expiry
        uint64 paidAt;
        uint64 releaseAfter; // paidAt + RELEASE_TIMEOUT, 0 if unpaid
        uint64 disputedAt;
        uint64 ruledAt;
        uint64 appealUntil;
        uint256 judgeBond; // USDC locked by the judge, 0 if none
        address judge; // fixed at creation, never changeable
        Status status;
        Ruling ruling;
        string memo;
        string reason; // dispute reason, "" if none
    }

    struct Agent {
        address owner;
        address agentAddress;
        string name;
        uint256 spendLimit;
        uint256 spent;
        uint64 expiry;
        bool revoked;
    }

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    /// @notice The stablecoin accepted for every payment (testnet USDC on HSK Chain).
    IERC20 public immutable token;

    /// @notice USDC locked in Paid + Disputed invoices.
    uint256 public escrowTotal;
    /// @notice USDC locked in judge bonds.
    uint256 public bondTotal;

    mapping(bytes32 invoiceId => Invoice) private _invoices;
    mapping(address creator => uint256 nonce) private _invoiceNonce;
    mapping(address agent => Agent) private _agents;
    /// @dev Name uniqueness is enforced per active agent; freed on revoke.
    mapping(bytes32 nameHash => address agent) private _nameToAgent;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event InvoiceCreated(
        bytes32 indexed invoiceId,
        address indexed creator,
        address indexed judge,
        uint256 amount,
        uint64 dueAt,
        string memo
    );
    event Paid(bytes32 indexed invoiceId, address indexed payer, uint256 amount);
    event Released(bytes32 indexed invoiceId, address indexed creator, uint256 amount);
    event Refunded(bytes32 indexed invoiceId, address indexed payer, uint256 amount);
    event InvoiceCancelled(bytes32 indexed invoiceId);
    event DisputeOpened(bytes32 indexed invoiceId, address indexed opener, string reason);
    event DisputeRuled(
        bytes32 indexed invoiceId, address indexed judge, bool release, uint256 bond, uint64 appealUntil
    );
    event DisputeAppealed(bytes32 indexed invoiceId, address indexed appellant);
    event RulingExecuted(
        bytes32 indexed invoiceId, address indexed judge, bool release, uint256 fee, uint256 bond
    );
    event DisputeResolvedExpired(bytes32 indexed invoiceId, address indexed payer, uint256 amount);
    event AgentRegistered(
        address indexed owner, address indexed agent, string name, uint256 spendLimit, uint64 expiry
    );
    event AgentRevoked(address indexed owner, address indexed agent);
    event AgentPayment(
        bytes32 indexed invoiceId, address indexed agent, address indexed owner, uint256 amount
    );

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error ZeroAmount();
    error InvalidDueDate();
    error InvoiceNotFound();
    error AmountMismatch(bytes32 invoiceId, uint256 expected, uint256 provided);
    error InvoiceNotOpen(bytes32 invoiceId);
    error InvoiceExpired(bytes32 invoiceId);
    error AlreadyPaid(bytes32 invoiceId);
    error NotCreator(address caller);
    error NotPayer(address caller);
    error NotPaid(bytes32 invoiceId);
    error NotDisputed(bytes32 invoiceId);
    error NotParty(address caller);
    error NotJudge(address caller);
    error AlreadyRuled(bytes32 invoiceId);
    error NoRuling(bytes32 invoiceId);
    error AppealWindowClosed(bytes32 invoiceId);
    error AppealWindowOpen(bytes32 invoiceId);
    error ReleaseTimeoutNotReached(bytes32 invoiceId);
    error JudgeSilentTimeoutNotReached(bytes32 invoiceId);
    error JudgeIsCreator();
    error EmptyName();
    error NameTaken(string name);
    error AgentAlreadyRegistered(address agent);
    error AgentNotFound(address agent);
    error AgentIsRevoked(address agent);
    error AgentExpired(address agent);
    error NotAgentOwner(address caller, address agent);
    error SpendLimitExceeded(address agent, uint256 spent, uint256 spendLimit, uint256 amount);
    error InvalidExpiry();
    error InvalidSpendLimit();

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // -------------------------------------------------------------------------
    // Invoices — human flow (escrowed)
    // -------------------------------------------------------------------------

    /// @notice Create an invoice for `amount` USDC (6 decimals).
    /// @param dueAt Unix timestamp after which the invoice can no longer be paid.
    ///        Use 0 for "no expiry".
    /// @param judge Fixed dispute judge for this invoice. Cannot be the creator.
    /// @return invoiceId `keccak256(creator, nonce)` — unpredictable, unique per creator.
    function createInvoice(uint256 amount, string calldata memo, uint64 dueAt, address judge)
        external
        returns (bytes32 invoiceId)
    {
        if (amount == 0) revert ZeroAmount();
        if (judge == address(0)) revert ZeroAddress();
        if (judge == msg.sender) revert JudgeIsCreator();
        // forge-lint: disable-next-line(block-timestamp) -- due dates are inherently timestamp-based.
        if (dueAt != 0 && dueAt <= block.timestamp) revert InvalidDueDate();

        uint256 nonce = _invoiceNonce[msg.sender]++;
        invoiceId = keccak256(abi.encodePacked(msg.sender, nonce));
        _invoices[invoiceId] = Invoice({
            creator: msg.sender,
            payer: address(0),
            agent: address(0),
            amount: amount,
            dueAt: dueAt,
            paidAt: 0,
            releaseAfter: 0,
            disputedAt: 0,
            ruledAt: 0,
            appealUntil: 0,
            judgeBond: 0,
            judge: judge,
            status: Status.Open,
            ruling: Ruling.None,
            memo: memo,
            reason: ""
        });
        emit InvoiceCreated(invoiceId, msg.sender, judge, amount, dueAt, memo);
    }

    /// @notice Pay `invoiceId` with USDC you have approved to this contract.
    /// @dev Reverts unless `amount` is exactly the invoice amount. Funds are
    ///      escrowed in this contract until release / refund / dispute resolution.
    function pay(bytes32 invoiceId, uint256 amount) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        _checkPayable(invoiceId, invoice);
        if (amount != invoice.amount) {
            revert AmountMismatch(invoiceId, invoice.amount, amount);
        }
        _recordPaid(invoiceId, invoice, msg.sender, address(0));
        token.safeTransferFrom(msg.sender, address(this), amount);
        escrowTotal += amount;
    }

    /// @notice Pay `invoiceId` with an EIP-3009 `ReceiveWithAuthorization` signed by `from`.
    /// @dev The signed nonce must be `authorizationNonce(invoiceId)`; that ties the
    ///      signature to this invoice, so a relayer can't reuse it for another invoice.
    ///      `to` in the signed message must be this contract. The buyer needs no gas.
    function payWithAuthorization(
        bytes32 invoiceId,
        address from,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        _checkPayable(invoiceId, invoice);
        uint256 amount = invoice.amount;
        _recordPaid(invoiceId, invoice, from, address(0));
        _receiveWithAuthorization(invoiceId, from, amount, validAfter, validBefore, v, r, s);
        escrowTotal += amount;
    }

    /// @notice Release escrowed funds to the creator: payer confirms delivery.
    /// @dev Only the payer, only while Paid (not disputed).
    function confirmDelivery(bytes32 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.payer != msg.sender) revert NotPayer(msg.sender);
        if (invoice.status != Status.Paid) revert NotPaid(invoiceId);
        uint256 amount = invoice.amount;
        invoice.status = Status.Released;
        escrowTotal -= amount;
        emit Released(invoiceId, invoice.creator, amount);
        token.safeTransfer(invoice.creator, amount);
    }

    /// @notice Release escrowed funds to the creator after the release timeout,
    ///         when the payer never disputed and never confirmed.
    /// @dev Only the creator, only while Paid, only after `releaseAfter`.
    function claimRelease(bytes32 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.creator != msg.sender) revert NotCreator(msg.sender);
        if (invoice.status != Status.Paid) revert NotPaid(invoiceId);
        // forge-lint: disable-next-line(block-timestamp) -- release timeout is inherently timestamp-based.
        if (block.timestamp < invoice.releaseAfter) revert ReleaseTimeoutNotReached(invoiceId);
        uint256 amount = invoice.amount;
        invoice.status = Status.Released;
        escrowTotal -= amount;
        emit Released(invoiceId, invoice.creator, amount);
        token.safeTransfer(invoice.creator, amount);
    }

    /// @notice Refund a paid invoice from escrow back to the payer.
    /// @dev Only the creator, only once, only while Paid (not disputed).
    function refund(bytes32 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.creator != msg.sender) revert NotCreator(msg.sender);
        if (invoice.status != Status.Paid) revert NotPaid(invoiceId);
        address payer = invoice.payer;
        uint256 amount = invoice.amount;
        invoice.status = Status.Refunded;
        escrowTotal -= amount;
        emit Refunded(invoiceId, payer, amount);
        token.safeTransfer(payer, amount);
    }

    /// @notice Cancel an open invoice. Only the creator, only before it is paid.
    function cancelInvoice(bytes32 invoiceId) external {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.creator != msg.sender) revert NotCreator(msg.sender);
        if (invoice.status != Status.Open) revert InvoiceNotOpen(invoiceId);
        if (_isExpired(invoice)) revert InvoiceExpired(invoiceId);
        invoice.status = Status.Cancelled;
        emit InvoiceCancelled(invoiceId);
    }

    // -------------------------------------------------------------------------
    // Disputes — bonded judge (TavernPay mechanism, ported to Solidity)
    // -------------------------------------------------------------------------

    /// @notice Open a dispute on a paid invoice. Either party may call.
    /// @dev Release / refund are blocked until the dispute resolves.
    function openDispute(bytes32 invoiceId, string calldata reason) external {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.status != Status.Paid) revert NotPaid(invoiceId);
        if (msg.sender != invoice.payer && msg.sender != invoice.creator) {
            revert NotParty(msg.sender);
        }
        invoice.status = Status.Disputed;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.disputedAt = uint64(block.timestamp);
        invoice.reason = reason;
        emit DisputeOpened(invoiceId, msg.sender, reason);
    }

    /// @notice The fixed judge rules AND stakes the bond in one call.
    /// @dev The judge must have approved this contract for `bond` first.
    ///      `bond = max(amount/10, MIN_JUDGE_BOND)`. Funds do NOT move yet —
    ///      the appeal window runs first.
    function ruleDispute(bytes32 invoiceId, bool release) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.status != Status.Disputed) revert NotDisputed(invoiceId);
        if (invoice.judge != msg.sender) revert NotJudge(msg.sender);
        if (invoice.ruling != Ruling.None) revert AlreadyRuled(invoiceId);
        uint256 bond = _judgeBondFor(invoice.amount);
        invoice.ruling = release ? Ruling.Release : Ruling.Refund;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.ruledAt = uint64(block.timestamp);
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.appealUntil = uint64(block.timestamp + APPEAL_WINDOW);
        invoice.judgeBond = bond;
        bondTotal += bond;
        emit DisputeRuled(invoiceId, msg.sender, release, bond, invoice.appealUntil);
        token.safeTransferFrom(msg.sender, address(this), bond);
    }

    /// @notice Either party rejects the ruling inside the appeal window.
    /// @dev The judge's whole bond is slashed and split between the parties;
    ///      the judge gets nothing. Payer receives `amount + bond/2` (floor);
    ///      creator receives `bond - bond/2` (the remainder — exact even for
    ///      odd bonds). Status becomes Refunded.
    function appeal(bytes32 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.status != Status.Disputed) revert NotDisputed(invoiceId);
        if (invoice.ruling == Ruling.None) revert NoRuling(invoiceId);
        // forge-lint: disable-next-line(block-timestamp) -- appeal window is inherently timestamp-based.
        if (block.timestamp >= invoice.appealUntil) revert AppealWindowClosed(invoiceId);
        if (msg.sender != invoice.payer && msg.sender != invoice.creator) {
            revert NotParty(msg.sender);
        }
        uint256 amount = invoice.amount;
        uint256 bond = invoice.judgeBond;
        invoice.status = Status.Refunded;
        escrowTotal -= amount;
        bondTotal -= bond;
        emit DisputeAppealed(invoiceId, msg.sender);
        token.safeTransfer(invoice.payer, amount + bond / 2);
        token.safeTransfer(invoice.creator, bond - bond / 2);
    }

    /// @notice Execute a ruling after the appeal window has passed. Anyone may call.
    /// @dev Fee = amount/100 (1%). Release: creator gets amount-fee, judge gets
    ///      bond+fee. Refund: payer gets amount-fee, judge gets bond+fee.
    function executeRuling(bytes32 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.status != Status.Disputed) revert NotDisputed(invoiceId);
        if (invoice.ruling == Ruling.None) revert NoRuling(invoiceId);
        // forge-lint: disable-next-line(block-timestamp) -- appeal window is inherently timestamp-based.
        if (block.timestamp < invoice.appealUntil) revert AppealWindowOpen(invoiceId);
        uint256 amount = invoice.amount;
        uint256 bond = invoice.judgeBond;
        uint256 fee = amount / JUDGE_FEE_DIVISOR;
        bool release = invoice.ruling == Ruling.Release;
        invoice.status = release ? Status.Released : Status.Refunded;
        escrowTotal -= amount;
        bondTotal -= bond;
        emit RulingExecuted(invoiceId, invoice.judge, release, fee, bond);
        if (release) {
            token.safeTransfer(invoice.creator, amount - fee);
        } else {
            token.safeTransfer(invoice.payer, amount - fee);
        }
        token.safeTransfer(invoice.judge, bond + fee);
    }

    /// @notice Liveness backstop: if the judge never rules within 7 days of the
    ///         dispute, either party may force a full refund to the payer.
    /// @dev No bond exists yet, no fee.
    function resolveExpiredDispute(bytes32 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.status != Status.Disputed) revert NotDisputed(invoiceId);
        if (invoice.ruling != Ruling.None) revert AlreadyRuled(invoiceId);
        // forge-lint: disable-next-line(block-timestamp) -- judge-silence timeout is inherently timestamp-based.
        if (block.timestamp < invoice.disputedAt + DISPUTE_RULE_TIMEOUT) {
            revert JudgeSilentTimeoutNotReached(invoiceId);
        }
        if (msg.sender != invoice.payer && msg.sender != invoice.creator) {
            revert NotParty(msg.sender);
        }
        uint256 amount = invoice.amount;
        invoice.status = Status.Refunded;
        escrowTotal -= amount;
        emit DisputeResolvedExpired(invoiceId, invoice.payer, amount);
        token.safeTransfer(invoice.payer, amount);
    }

    /// @notice Judge bond for an invoice amount: `max(amount/10, MIN_JUDGE_BOND)`.
    function judgeBondFor(uint256 amount) external pure returns (uint256) {
        return _judgeBondFor(amount);
    }

    // -------------------------------------------------------------------------
    // Agent registry (on-contract; ERC-8004-style shape, see contract docs)
    // -------------------------------------------------------------------------

    /// @notice Register an agent under your ownership, with a spending limit and expiry.
    /// @dev Names must be unique among active agents. Re-registering a revoked agent
    ///      is allowed and resets its `spent` to zero.
    function registerAgent(string calldata name, address agentAddress, uint256 spendLimit, uint64 expiry)
        external
    {
        if (bytes(name).length == 0) revert EmptyName();
        if (agentAddress == address(0)) revert ZeroAddress();
        if (spendLimit == 0) revert InvalidSpendLimit();
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (expiry <= block.timestamp) revert InvalidExpiry();

        Agent storage existing = _agents[agentAddress];
        if (existing.owner != address(0) && !existing.revoked) {
            revert AgentAlreadyRegistered(agentAddress);
        }
        bytes32 nameHash = keccak256(bytes(name));
        address nameOwner = _nameToAgent[nameHash];
        if (nameOwner != address(0) && nameOwner != agentAddress) {
            revert NameTaken(name);
        }
        // A revoked agent's name was freed on revoke; re-registering the same
        // agent under the same name is fine.

        _agents[agentAddress] = Agent({
            owner: msg.sender,
            agentAddress: agentAddress,
            name: name,
            spendLimit: spendLimit,
            spent: 0,
            expiry: expiry,
            revoked: false
        });
        _nameToAgent[nameHash] = agentAddress;
        emit AgentRegistered(msg.sender, agentAddress, name, spendLimit, expiry);
    }

    /// @notice Revoke an agent. Takes effect immediately for all later payments.
    /// @dev The owner can also set their ERC-20 allowance to this contract to 0 as a
    ///      second layer, but `revokeAgent` alone already blocks every agent payment.
    function revokeAgent(address agentAddress) external {
        Agent storage agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        if (agent.owner != msg.sender) revert NotAgentOwner(msg.sender, agentAddress);
        if (agent.revoked) revert AgentIsRevoked(agentAddress);
        agent.revoked = true;
        delete _nameToAgent[keccak256(bytes(agent.name))];
        emit AgentRevoked(msg.sender, agentAddress);
    }

    // -------------------------------------------------------------------------
    // Agent payments (escrowed)
    // -------------------------------------------------------------------------

    /// @notice Pay `invoiceId` as a registered agent, pulling USDC from the owner
    ///         into escrow.
    /// @dev Only the agent address itself may call this (the agent key, never the
    ///      owner's). The owner must have approved this contract for at least the
    ///      invoice amount; the approval is capped by the agent's on-chain spend limit.
    ///      Revoke / expiry / limit are all checked BEFORE any token movement.
    function payAsAgent(bytes32 invoiceId, address agentAddress) external nonReentrant {
        if (msg.sender != agentAddress) revert NotAgentOwner(msg.sender, agentAddress);
        Invoice storage invoice = _invoice(invoiceId);
        Agent storage agent = _checkAgentPayable(invoiceId, invoice, agentAddress);
        uint256 amount = invoice.amount;
        _recordAgentPaid(invoiceId, invoice, agent, amount);
        // `from` is the registered agent's owner, bounded by the on-chain spend limit + revoke/expiry checks.
        // forge-lint: disable-next-line(arbitrary-send-erc20)
        token.safeTransferFrom(agent.owner, address(this), amount);
        escrowTotal += amount;
    }

    /// @notice Gasless agent payment: the owner signs EIP-3009 off-chain and anyone
    ///         (e.g. a relayer) submits it. Same on-chain checks as `payAsAgent`.
    /// @dev `from` must be the agent's registered owner; the signed nonce must be
    ///      `authorizationNonce(invoiceId)`.
    function payAsAgentWithAuthorization(
        bytes32 invoiceId,
        address agentAddress,
        address from,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        Invoice storage invoice = _invoice(invoiceId);
        Agent storage agent = _checkAgentPayable(invoiceId, invoice, agentAddress);
        if (agent.owner != from) revert NotAgentOwner(from, agentAddress);
        uint256 amount = invoice.amount;
        _recordAgentPaid(invoiceId, invoice, agent, amount);
        _receiveWithAuthorization(invoiceId, from, amount, validAfter, validBefore, v, r, s);
        escrowTotal += amount;
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    /// @notice The EIP-3009 nonce a payer must sign to pay `invoiceId` through this contract.
    function authorizationNonce(bytes32 invoiceId) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), invoiceId));
    }

    /// @notice Current status of an invoice. Open invoices past `dueAt` read as Expired.
    function statusOf(bytes32 invoiceId) external view returns (Status) {
        Invoice storage invoice = _invoice(invoiceId);
        if (invoice.status == Status.Open && _isExpired(invoice)) return Status.Expired;
        return invoice.status;
    }

    function invoiceOf(bytes32 invoiceId) external view returns (Invoice memory) {
        return _invoices[invoiceId];
    }

    function agentOf(address agentAddress) external view returns (Agent memory) {
        return _agents[agentAddress];
    }

    /// @notice Amount an agent has spent so far against its limit.
    function spentOf(address agentAddress) external view returns (uint256) {
        return _agents[agentAddress].spent;
    }

    /// @notice True when the agent is registered, not revoked, and not expired.
    function isAgentActive(address agentAddress) external view returns (bool) {
        Agent storage agent = _agents[agentAddress];
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        return agent.owner != address(0) && !agent.revoked && block.timestamp <= agent.expiry;
    }

    /// @notice Remaining spendable amount for an agent (0 when inactive).
    function remainingSpend(address agentAddress) external view returns (uint256) {
        Agent storage agent = _agents[agentAddress];
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (agent.owner == address(0) || agent.revoked || block.timestamp > agent.expiry) return 0;
        return agent.spendLimit - agent.spent;
    }

    function isPaid(bytes32 invoiceId) external view returns (bool) {
        return _invoices[invoiceId].status == Status.Paid;
    }

    /// @notice USDC actually held by this contract (escrow + bonds).
    function escrowBalance() external view returns (uint256) {
        return token.balanceOf(address(this));
    }

    /// @notice Solvency invariant: held balance == escrowTotal + bondTotal.
    // forge-lint: disable-next-line(incorrect-strict-equality) -- intentional invariant check, view-only.
    function solvencyOk() external view returns (bool) {
        return token.balanceOf(address(this)) == escrowTotal + bondTotal;
    }

    // -------------------------------------------------------------------------
    // Internal
    // -------------------------------------------------------------------------

    function _judgeBondFor(uint256 amount) private pure returns (uint256) {
        uint256 tenth = amount / 10;
        return tenth > MIN_JUDGE_BOND ? tenth : MIN_JUDGE_BOND;
    }

    function _invoice(bytes32 invoiceId) private view returns (Invoice storage invoice) {
        invoice = _invoices[invoiceId];
        if (invoice.creator == address(0)) revert InvoiceNotFound();
    }

    function _isExpired(Invoice storage invoice) private view returns (bool) {
        // forge-lint: disable-next-line(block-timestamp) -- due dates are inherently timestamp-based.
        return invoice.dueAt != 0 && block.timestamp > invoice.dueAt;
    }

    /// @dev Single EIP-3009 call site (kept separate to avoid stack-too-deep in callers).
    function _receiveWithAuthorization(
        bytes32 invoiceId,
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) private {
        // Effects (Paid + spent) are recorded before this call, and every caller is nonReentrant.
        // forgefmt: disable-start
        // forge-lint: disable-next-line(reentrancy-no-eth)
        IERC3009(address(token)).receiveWithAuthorization(from, address(this), amount, validAfter, validBefore, authorizationNonce(invoiceId), v, r, s);
        // forgefmt: disable-end
    }

    /// @dev Shared "can this invoice be paid now" gate for human payments.
    function _checkPayable(bytes32 invoiceId, Invoice storage invoice) private view {
        if (invoice.status == Status.Paid) revert AlreadyPaid(invoiceId);
        if (invoice.status != Status.Open) revert InvoiceNotOpen(invoiceId);
        if (_isExpired(invoice)) revert InvoiceExpired(invoiceId);
    }

    function _recordPaid(bytes32 invoiceId, Invoice storage invoice, address payer, address agentAddr) private {
        invoice.status = Status.Paid;
        invoice.payer = payer;
        invoice.agent = agentAddr;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.paidAt = uint64(block.timestamp);
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.releaseAfter = uint64(block.timestamp + RELEASE_TIMEOUT);
        emit Paid(invoiceId, payer, invoice.amount);
    }

    /// @dev Agent gate: invoice payable AND agent registered, not revoked, not expired,
    ///      and with enough remaining limit. All checks run before any token movement.
    function _checkAgentPayable(bytes32 invoiceId, Invoice storage invoice, address agentAddress)
        private
        view
        returns (Agent storage agent)
    {
        _checkPayable(invoiceId, invoice);
        agent = _agents[agentAddress];
        if (agent.owner == address(0)) revert AgentNotFound(agentAddress);
        if (agent.revoked) revert AgentIsRevoked(agentAddress);
        // forge-lint: disable-next-line(block-timestamp) -- session expiry is inherently timestamp-based.
        if (block.timestamp > agent.expiry) revert AgentExpired(agentAddress);
        if (agent.spent + invoice.amount > agent.spendLimit) {
            revert SpendLimitExceeded(agentAddress, agent.spent, agent.spendLimit, invoice.amount);
        }
    }

    /// @dev Effects for an agent payment: mark the invoice Paid and accumulate `spent`
    ///      before the token transfer (checks-effects-interactions).
    function _recordAgentPaid(bytes32 invoiceId, Invoice storage invoice, Agent storage agent, uint256 amount)
        private
    {
        invoice.status = Status.Paid;
        invoice.payer = agent.owner;
        invoice.agent = agent.agentAddress;
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.paidAt = uint64(block.timestamp);
        // forge-lint: disable-next-line(unsafe-typecast) -- unix timestamps fit in uint64 for centuries.
        invoice.releaseAfter = uint64(block.timestamp + RELEASE_TIMEOUT);
        agent.spent += amount;
        emit Paid(invoiceId, agent.owner, amount);
        emit AgentPayment(invoiceId, agent.agentAddress, agent.owner, amount);
    }
}
