// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayHSK} from "../src/AevumPayHSK.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {Signing} from "./Signing.sol";

/// @notice Unit tests for AevumPayHSK: invoice + escrow + bonded-judge disputes
///         + agent registry, all against the local MockUSDC (6 decimals, EIP-3009).
///         Every test asserts the solvency invariant at the end:
///         `token.balanceOf(pay) == escrowTotal + bondTotal`.
contract AevumPayHSKTest is Test {
    MockUSDC token;
    AevumPayHSK pay;

    address merchant = makeAddr("merchant");
    address buyer;
    uint256 buyerKey;
    address owner;
    uint256 ownerKey;
    address agent = makeAddr("agent");
    address judge;
    uint256 judgeKey;
    address relayer = makeAddr("relayer");

    uint256 constant PRICE = 5e6; // 5 USDC
    uint256 constant LIMIT = 20e6; // 20 USDC agent spend limit

    function setUp() public {
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (owner, ownerKey) = makeAddrAndKey("owner");
        (judge, judgeKey) = makeAddrAndKey("judge");
        token = new MockUSDC();
        pay = new AevumPayHSK(IERC20(address(token)));
        token.mint(buyer, 100e6);
        token.mint(owner, 100e6);
        token.mint(judge, 100e6);
    }

    // ---------- helpers ----------

    function _invoice(uint256 amount, uint64 dueAt) internal returns (bytes32 id) {
        vm.prank(merchant);
        id = pay.createInvoice(amount, "test invoice", dueAt, judge);
    }

    function _pay(bytes32 id, uint256 amount) internal {
        vm.startPrank(buyer);
        token.approve(address(pay), amount);
        pay.pay(id, amount);
        vm.stopPrank();
    }

    function _registerAgent() internal {
        vm.prank(owner);
        pay.registerAgent("helper-1", agent, LIMIT, uint64(block.timestamp + 30 days));
    }

    function _sign(address from, uint256 pk, bytes32 invoiceId, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: from,
            to: address(pay),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: pay.authorizationNonce(invoiceId)
        });
        return Signing.signReceive(vm, pk, token.DOMAIN_SEPARATOR(), a);
    }

    function _assertSolvent() internal view {
        assertTrue(pay.solvencyOk());
        assertEq(token.balanceOf(address(pay)), pay.escrowTotal() + pay.bondTotal());
    }

    // ---------- createInvoice ----------

    function test_createInvoice_storesAmountJudgeAndUniqueIds() public {
        vm.startPrank(merchant);
        bytes32 id1 = pay.createInvoice(PRICE, "first", 0, judge);
        bytes32 id2 = pay.createInvoice(PRICE, "second", 0, judge);
        vm.stopPrank();

        assertTrue(id1 != id2);
        AevumPayHSK.Invoice memory inv = pay.invoiceOf(id1);
        assertEq(inv.creator, merchant);
        assertEq(inv.judge, judge);
        assertEq(inv.amount, PRICE);
        assertEq(inv.memo, "first");
        assertEq(uint8(inv.status), uint8(AevumPayHSK.Status.Open));
        assertEq(uint8(pay.statusOf(id1)), uint8(AevumPayHSK.Status.Open));
        assertFalse(pay.isPaid(id1));
        assertEq(uint8(inv.ruling), uint8(AevumPayHSK.Ruling.None));
    }

    function test_createInvoice_revertsOnZeroAmount() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPayHSK.ZeroAmount.selector);
        pay.createInvoice(0, "free?", 0, judge);
    }

    function test_createInvoice_revertsOnPastDueDate() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPayHSK.InvalidDueDate.selector);
        pay.createInvoice(PRICE, "late", uint64(block.timestamp), judge);
    }

    function test_createInvoice_revertsOnZeroJudge() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPayHSK.ZeroAddress.selector);
        pay.createInvoice(PRICE, "no judge", 0, address(0));
    }

    function test_createInvoice_revertsWhenJudgeIsCreator() public {
        vm.prank(merchant);
        vm.expectRevert(AevumPayHSK.JudgeIsCreator.selector);
        pay.createInvoice(PRICE, "self-judged", 0, merchant);
    }

    function test_createInvoice_unknownIdReverts() public {
        vm.expectRevert(AevumPayHSK.InvoiceNotFound.selector);
        pay.statusOf(keccak256("nope"));
    }

    // ---------- pay (human, approve + call) — escrowed ----------

    function test_pay_escrowsFunds() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        vm.expectEmit(true, true, false, true, address(pay));
        emit AevumPayHSK.Paid(id, buyer, PRICE);
        pay.pay(id, PRICE);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), 0); // NOT paid out yet — escrowed
        assertEq(token.balanceOf(address(pay)), PRICE);
        assertEq(pay.escrowTotal(), PRICE);
        assertEq(pay.bondTotal(), 0);
        assertTrue(pay.isPaid(id));
        AevumPayHSK.Invoice memory inv = pay.invoiceOf(id);
        assertEq(inv.payer, buyer);
        assertEq(inv.amount, PRICE);
        assertEq(inv.paidAt, block.timestamp);
        assertEq(inv.releaseAfter, block.timestamp + 7 days);
        _assertSolvent();
    }

    function test_pay_revertsOnWrongAmount() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE + 1);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AmountMismatch.selector, id, PRICE, PRICE + 1));
        pay.pay(id, PRICE + 1);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AmountMismatch.selector, id, PRICE, PRICE - 1));
        pay.pay(id, PRICE - 1);
        vm.stopPrank();
        assertFalse(pay.isPaid(id));
        _assertSolvent();
    }

    function test_pay_revertsOnSecondPayment() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AlreadyPaid.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
        _assertSolvent();
    }

    function test_pay_revertsWithoutApproval() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(buyer);
        vm.expectRevert();
        pay.pay(id, PRICE);
        assertFalse(pay.isPaid(id));
        _assertSolvent();
    }

    // ---------- payWithAuthorization (human, gasless) ----------

    function test_payWithAuthorization_relayerSubmitsAndEscrows() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);

        vm.prank(relayer); // the buyer never sends a transaction
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), 0);
        assertEq(token.balanceOf(address(pay)), PRICE);
        assertEq(token.balanceOf(buyer), 95e6);
        assertTrue(pay.isPaid(id));
        assertTrue(token.authorizationState(buyer, pay.authorizationNonce(id)));
        _assertSolvent();
    }

    function test_payWithAuthorization_wrongNonceReverts() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(pay),
            value: PRICE,
            validAfter: 0,
            validBefore: deadline,
            nonce: keccak256("random-nonce")
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);

        vm.prank(relayer);
        vm.expectRevert(MockUSDC.InvalidSignature.selector);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertFalse(pay.isPaid(id));
    }

    function test_payWithAuthorization_signatureForOtherInvoiceReverts() public {
        bytes32 idA = _invoice(PRICE, 0);
        bytes32 idB = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, idA, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(MockUSDC.InvalidSignature.selector);
        pay.payWithAuthorization(idB, buyer, 0, deadline, v, r, s);
        assertFalse(pay.isPaid(idA));
        assertFalse(pay.isPaid(idB));
    }

    function test_payWithAuthorization_noReplay() public {
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);

        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AlreadyPaid.selector, id));
        pay.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
    }

    // ---------- release: confirmDelivery / claimRelease ----------

    function test_confirmDelivery_releasesToCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);

        vm.prank(buyer);
        vm.expectEmit(true, true, false, true, address(pay));
        emit AevumPayHSK.Released(id, merchant, PRICE);
        pay.confirmDelivery(id);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(pay)), 0);
        assertEq(pay.escrowTotal(), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Released));
        _assertSolvent();
    }

    function test_confirmDelivery_revertsWhenNotPayer() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotPayer.selector, merchant));
        pay.confirmDelivery(id);
    }

    function test_confirmDelivery_revertsWhenNotPaid() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotPayer.selector, buyer));
        pay.confirmDelivery(id);
    }

    function test_claimRelease_revertsBeforeTimeout() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.ReleaseTimeoutNotReached.selector, id));
        pay.claimRelease(id);
    }

    function test_claimRelease_succeedsAfterTimeout() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.warp(block.timestamp + 7 days);
        vm.prank(merchant);
        pay.claimRelease(id);
        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(pay)), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Released));
        _assertSolvent();
    }

    function test_claimRelease_revertsWhenNotCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.warp(block.timestamp + 7 days);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotCreator.selector, buyer));
        pay.claimRelease(id);
    }

    // ---------- refund (from escrow) ----------

    function test_refund_returnsEscrowToPayer() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);

        vm.prank(merchant);
        vm.expectEmit(true, true, false, true, address(pay));
        emit AevumPayHSK.Refunded(id, buyer, PRICE);
        pay.refund(id);

        assertEq(token.balanceOf(buyer), 100e6);
        assertEq(token.balanceOf(merchant), 0);
        assertEq(token.balanceOf(address(pay)), 0);
        assertEq(pay.escrowTotal(), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Refunded));
        _assertSolvent();
    }

    function test_refund_revertsWhenNotCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotCreator.selector, buyer));
        pay.refund(id);
    }

    function test_refund_revertsWhenNotPaid() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotPaid.selector, id));
        pay.refund(id);
    }

    function test_refund_revertsTwice() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.prank(merchant);
        pay.refund(id);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotPaid.selector, id));
        pay.refund(id);
    }

    // ---------- cancel ----------

    function test_cancel_byCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(merchant);
        pay.cancelInvoice(id);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Cancelled));

        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.InvoiceNotOpen.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
    }

    function test_cancel_revertsWhenNotCreator() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotCreator.selector, buyer));
        pay.cancelInvoice(id);
    }

    function test_cancel_revertsWhenPaid() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.InvoiceNotOpen.selector, id));
        pay.cancelInvoice(id);
    }

    // ---------- expiry ----------

    function test_expiredInvoice_readsExpiredAndCannotBePaid() public {
        bytes32 id = _invoice(PRICE, uint64(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Expired));

        vm.startPrank(buyer);
        token.approve(address(pay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.InvoiceExpired.selector, id));
        pay.pay(id, PRICE);
        vm.stopPrank();
    }

    // ---------- disputes ----------

    function test_judgeBondFor_floorAndTenth() public view {
        assertEq(pay.judgeBondFor(5e6), 500_000); // 10% of 5 USDC
        assertEq(pay.judgeBondFor(500_000), 100_000); // floor binds (10% = 50k)
        assertEq(pay.judgeBondFor(1_000_000), 100_000); // 10% = 100k = floor
        assertEq(pay.judgeBondFor(100e6), 10e6); // 10% of 100 USDC
    }

    function _disputedInvoice() internal returns (bytes32 id) {
        id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.prank(buyer);
        pay.openDispute(id, "goods never arrived");
    }

    function test_openDispute_byPayerAndCreator() public {
        bytes32 id = _disputedInvoice();
        AevumPayHSK.Invoice memory inv = pay.invoiceOf(id);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Disputed));
        assertEq(inv.disputedAt, block.timestamp);
        assertEq(inv.reason, "goods never arrived");

        // Release is blocked while disputed.
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotPaid.selector, id));
        pay.confirmDelivery(id);
        // Refund is blocked while disputed.
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotPaid.selector, id));
        pay.refund(id);
        _assertSolvent();
    }

    function test_openDispute_revertsWhenNotParty() public {
        bytes32 id = _invoice(PRICE, 0);
        _pay(id, PRICE);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotParty.selector, relayer));
        pay.openDispute(id, "not my invoice");
    }

    function test_openDispute_revertsWhenNotPaid() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotPaid.selector, id));
        pay.openDispute(id, "too early");
    }

    function test_ruleDispute_stakesBond() public {
        bytes32 id = _disputedInvoice();
        uint256 bond = pay.judgeBondFor(PRICE); // 500_000
        vm.startPrank(judge);
        token.approve(address(pay), bond);
        pay.ruleDispute(id, true);
        vm.stopPrank();

        AevumPayHSK.Invoice memory inv = pay.invoiceOf(id);
        assertEq(uint8(inv.ruling), uint8(AevumPayHSK.Ruling.Release));
        assertEq(inv.judgeBond, bond);
        assertEq(inv.appealUntil, block.timestamp + 48 hours);
        assertEq(pay.bondTotal(), bond);
        assertEq(token.balanceOf(address(pay)), PRICE + bond);
        _assertSolvent();
    }

    function test_ruleDispute_revertsWhenNotJudge() public {
        bytes32 id = _disputedInvoice();
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotJudge.selector, buyer));
        pay.ruleDispute(id, true);
    }

    function test_ruleDispute_revertsTwice() public {
        bytes32 id = _disputedInvoice();
        vm.startPrank(judge);
        token.approve(address(pay), 2 * pay.judgeBondFor(PRICE));
        pay.ruleDispute(id, true);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AlreadyRuled.selector, id));
        pay.ruleDispute(id, false);
        vm.stopPrank();
    }

    function test_appeal_slashesJudgeBond() public {
        bytes32 id = _disputedInvoice();
        uint256 bond = pay.judgeBondFor(PRICE); // 500_000
        vm.startPrank(judge);
        token.approve(address(pay), bond);
        pay.ruleDispute(id, true); // judge rules release
        vm.stopPrank();

        // Payer appeals: judge gets nothing.
        vm.prank(buyer);
        pay.appeal(id);

        assertEq(token.balanceOf(buyer), 100e6 - PRICE + PRICE + bond / 2); // 100e6 + 250_000
        assertEq(token.balanceOf(merchant), bond - bond / 2); // 250_000
        assertEq(token.balanceOf(judge), 100e6 - bond); // bond lost
        assertEq(token.balanceOf(address(pay)), 0);
        assertEq(pay.escrowTotal(), 0);
        assertEq(pay.bondTotal(), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Refunded));
        _assertSolvent();
    }

    function test_appeal_revertsAfterWindow() public {
        bytes32 id = _disputedInvoice();
        vm.startPrank(judge);
        token.approve(address(pay), pay.judgeBondFor(PRICE));
        pay.ruleDispute(id, true);
        vm.stopPrank();
        vm.warp(block.timestamp + 49 hours);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AppealWindowClosed.selector, id));
        pay.appeal(id);
    }

    function test_appeal_revertsWhenNotParty() public {
        bytes32 id = _disputedInvoice();
        vm.startPrank(judge);
        token.approve(address(pay), pay.judgeBondFor(PRICE));
        pay.ruleDispute(id, true);
        vm.stopPrank();
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotParty.selector, relayer));
        pay.appeal(id);
    }

    function test_executeRuling_release_paysCreatorMinusFeeAndJudgeBondPlusFee() public {
        bytes32 id = _disputedInvoice();
        uint256 bond = pay.judgeBondFor(PRICE); // 500_000
        uint256 fee = PRICE / 100; // 50_000
        vm.startPrank(judge);
        token.approve(address(pay), bond);
        pay.ruleDispute(id, true);
        vm.stopPrank();

        vm.warp(block.timestamp + 49 hours);
        vm.prank(relayer); // anyone may execute
        pay.executeRuling(id);

        assertEq(token.balanceOf(merchant), PRICE - fee);
        assertEq(token.balanceOf(judge), 100e6 - bond + bond + fee); // bond back + fee
        assertEq(token.balanceOf(buyer), 100e6 - PRICE);
        assertEq(token.balanceOf(address(pay)), 0);
        assertEq(pay.escrowTotal(), 0);
        assertEq(pay.bondTotal(), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Released));
        _assertSolvent();
    }

    function test_executeRuling_refund_paysPayerMinusFeeAndJudgeBondPlusFee() public {
        bytes32 id = _disputedInvoice();
        uint256 bond = pay.judgeBondFor(PRICE);
        uint256 fee = PRICE / 100;
        vm.startPrank(judge);
        token.approve(address(pay), bond);
        pay.ruleDispute(id, false); // judge rules refund
        vm.stopPrank();

        vm.warp(block.timestamp + 49 hours);
        pay.executeRuling(id);

        assertEq(token.balanceOf(buyer), 100e6 - PRICE + PRICE - fee);
        assertEq(token.balanceOf(judge), 100e6 + fee);
        assertEq(token.balanceOf(merchant), 0);
        assertEq(token.balanceOf(address(pay)), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Refunded));
        _assertSolvent();
    }

    function test_executeRuling_revertsBeforeWindow() public {
        bytes32 id = _disputedInvoice();
        vm.startPrank(judge);
        token.approve(address(pay), pay.judgeBondFor(PRICE));
        pay.ruleDispute(id, true);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AppealWindowOpen.selector, id));
        pay.executeRuling(id);
    }

    function test_executeRuling_revertsWithNoRuling() public {
        bytes32 id = _disputedInvoice();
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NoRuling.selector, id));
        pay.executeRuling(id);
    }

    function test_resolveExpiredDispute_fullRefundAfter7dSilence() public {
        bytes32 id = _disputedInvoice();
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(buyer);
        pay.resolveExpiredDispute(id);
        assertEq(token.balanceOf(buyer), 100e6);
        assertEq(token.balanceOf(address(pay)), 0);
        assertEq(pay.escrowTotal(), 0);
        assertEq(uint8(pay.statusOf(id)), uint8(AevumPayHSK.Status.Refunded));
        _assertSolvent();
    }

    function test_resolveExpiredDispute_revertsBefore7d() public {
        bytes32 id = _disputedInvoice();
        vm.warp(block.timestamp + 6 days);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPayHSK.JudgeSilentTimeoutNotReached.selector, id)
        );
        pay.resolveExpiredDispute(id);
    }

    function test_resolveExpiredDispute_revertsAfterRuling() public {
        bytes32 id = _disputedInvoice();
        vm.startPrank(judge);
        token.approve(address(pay), pay.judgeBondFor(PRICE));
        pay.ruleDispute(id, true);
        vm.stopPrank();
        vm.warp(block.timestamp + 8 days);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AlreadyRuled.selector, id));
        pay.resolveExpiredDispute(id);
    }

    function test_disputeOnAgentPaidInvoice() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        assertEq(pay.invoiceOf(id).agent, agent);
        assertEq(pay.invoiceOf(id).payer, owner);

        // Owner (payer) disputes; judge rules refund; execute.
        vm.prank(owner);
        pay.openDispute(id, "agent bought the wrong thing");
        uint256 bond = pay.judgeBondFor(PRICE);
        vm.startPrank(judge);
        token.approve(address(pay), bond);
        pay.ruleDispute(id, false);
        vm.stopPrank();
        vm.warp(block.timestamp + 49 hours);
        pay.executeRuling(id);
        assertEq(token.balanceOf(owner), 100e6 - PRICE + PRICE - PRICE / 100);
        assertEq(pay.spentOf(agent), PRICE); // spent stays recorded
        _assertSolvent();
    }

    // ---------- agent registry ----------

    function test_registerAgent_storesFields() public {
        _registerAgent();
        AevumPayHSK.Agent memory a = pay.agentOf(agent);
        assertEq(a.owner, owner);
        assertEq(a.name, "helper-1");
        assertEq(a.spendLimit, LIMIT);
        assertEq(a.spent, 0);
        assertFalse(a.revoked);
        assertTrue(pay.isAgentActive(agent));
        assertEq(pay.remainingSpend(agent), LIMIT);
    }

    function test_registerAgent_revertsOnEmptyName() public {
        vm.prank(owner);
        vm.expectRevert(AevumPayHSK.EmptyName.selector);
        pay.registerAgent("", agent, LIMIT, uint64(block.timestamp + 1 days));
    }

    function test_registerAgent_revertsOnZeroAddressOrLimitOrExpiry() public {
        vm.startPrank(owner);
        vm.expectRevert(AevumPayHSK.ZeroAddress.selector);
        pay.registerAgent("x", address(0), LIMIT, uint64(block.timestamp + 1 days));
        vm.expectRevert(AevumPayHSK.InvalidSpendLimit.selector);
        pay.registerAgent("x", agent, 0, uint64(block.timestamp + 1 days));
        vm.expectRevert(AevumPayHSK.InvalidExpiry.selector);
        pay.registerAgent("x", agent, LIMIT, uint64(block.timestamp));
        vm.stopPrank();
    }

    function test_registerAgent_revertsOnDuplicateAgent() public {
        _registerAgent();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AgentAlreadyRegistered.selector, agent));
        pay.registerAgent("helper-2", agent, LIMIT, uint64(block.timestamp + 1 days));
    }

    function test_registerAgent_revertsOnDuplicateName() public {
        _registerAgent();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NameTaken.selector, "helper-1"));
        pay.registerAgent("helper-1", makeAddr("agent2"), LIMIT, uint64(block.timestamp + 1 days));
    }

    function test_revokeAgent_byOwnerBlocksPayments() public {
        _registerAgent();
        vm.prank(owner);
        pay.revokeAgent(agent);
        assertFalse(pay.isAgentActive(agent));
        assertEq(pay.remainingSpend(agent), 0);

        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AgentIsRevoked.selector, agent));
        pay.payAsAgent(id, agent);
    }

    function test_revokeAgent_revertsWhenNotOwner() public {
        _registerAgent();
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotAgentOwner.selector, buyer, agent));
        pay.revokeAgent(agent);
    }

    function test_reregisterAfterRevoke_resetsSpent() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(agent);
        pay.payAsAgent(id, agent);
        assertEq(pay.spentOf(agent), PRICE);

        vm.prank(owner);
        pay.revokeAgent(agent);
        vm.prank(owner);
        pay.registerAgent("helper-1", agent, LIMIT, uint64(block.timestamp + 30 days));
        assertEq(pay.spentOf(agent), 0);
        assertTrue(pay.isAgentActive(agent));
    }

    // ---------- payAsAgent (approve + transferFrom into escrow) ----------

    function test_payAsAgent_escrowsOwnerFunds() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);

        vm.prank(agent);
        pay.payAsAgent(id, agent);

        assertEq(token.balanceOf(merchant), 0);
        assertEq(token.balanceOf(address(pay)), PRICE);
        assertEq(token.balanceOf(owner), 100e6 - PRICE);
        assertEq(pay.escrowTotal(), PRICE);
        assertTrue(pay.isPaid(id));
        assertEq(pay.spentOf(agent), PRICE);
        assertEq(pay.remainingSpend(agent), LIMIT - PRICE);
        assertEq(pay.invoiceOf(id).payer, owner);
        _assertSolvent();
    }

    function test_payAsAgent_onlyAgentMayCall() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.prank(owner); // the owner is NOT the agent key
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotAgentOwner.selector, owner, agent));
        pay.payAsAgent(id, agent);
    }

    function test_payAsAgent_revertsWhenUnregistered() public {
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AgentNotFound.selector, agent));
        pay.payAsAgent(id, agent);
    }

    function test_payAsAgent_spentAccumulatesAcrossInvoices() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        assertEq(pay.spentOf(agent), 3 * PRICE);
        assertEq(pay.remainingSpend(agent), LIMIT - 3 * PRICE);
        assertEq(pay.escrowTotal(), 3 * PRICE);
        _assertSolvent();
    }

    function test_payAsAgent_revertsWhenOverSpendLimit() public {
        _registerAgent();
        vm.prank(owner);
        token.approve(address(pay), 100e6);
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = _invoice(PRICE, 0);
            vm.prank(agent);
            pay.payAsAgent(id, agent);
        }
        bytes32 big = _invoice(10e6, 0);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPayHSK.SpendLimitExceeded.selector, agent, 3 * PRICE, LIMIT, 10e6)
        );
        pay.payAsAgent(big, agent);
        assertFalse(pay.isPaid(big));
        _assertSolvent();
    }

    function test_payAsAgent_revertsWhenSessionExpired() public {
        vm.prank(owner);
        pay.registerAgent("short-lived", agent, LIMIT, uint64(block.timestamp + 1 days));
        bytes32 id = _invoice(PRICE, 0);
        vm.prank(owner);
        token.approve(address(pay), LIMIT);
        vm.warp(block.timestamp + 2 days);
        assertFalse(pay.isAgentActive(agent));

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AgentExpired.selector, agent));
        pay.payAsAgent(id, agent);
    }

    // ---------- payAsAgentWithAuthorization (gasless, relayer submits) ----------

    function test_payAsAgentWithAuthorization_relayerSubmitsAndEscrows() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, id, PRICE, deadline);

        vm.prank(relayer);
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), 0);
        assertEq(token.balanceOf(address(pay)), PRICE);
        assertEq(token.balanceOf(owner), 100e6 - PRICE);
        assertEq(pay.spentOf(agent), PRICE);
        assertTrue(pay.isPaid(id));
        _assertSolvent();
    }

    function test_payAsAgentWithAuthorization_revertsWhenFromIsNotOwner() public {
        _registerAgent();
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyer, buyerKey, id, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.NotAgentOwner.selector, buyer, agent));
        pay.payAsAgentWithAuthorization(id, agent, buyer, 0, deadline, v, r, s);
    }

    function test_payAsAgentWithAuthorization_signatureBoundToInvoice() public {
        _registerAgent();
        bytes32 idA = _invoice(PRICE, 0);
        bytes32 idB = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, idA, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(MockUSDC.InvalidSignature.selector);
        pay.payAsAgentWithAuthorization(idB, agent, owner, 0, deadline, v, r, s);
        assertFalse(pay.isPaid(idA));
        assertEq(pay.spentOf(agent), 0);
    }

    function test_payAsAgentWithAuthorization_revertsWhenRevoked() public {
        _registerAgent();
        vm.prank(owner);
        pay.revokeAgent(agent);
        bytes32 id = _invoice(PRICE, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, id, PRICE, deadline);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AevumPayHSK.AgentIsRevoked.selector, agent));
        pay.payAsAgentWithAuthorization(id, agent, owner, 0, deadline, v, r, s);
    }

    function test_payAsAgentWithAuthorization_revertsWhenOverLimit() public {
        _registerAgent();
        bytes32 big = _invoice(LIMIT + 1, 0);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(owner, ownerKey, big, LIMIT + 1, deadline);

        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(AevumPayHSK.SpendLimitExceeded.selector, agent, 0, LIMIT, LIMIT + 1)
        );
        pay.payAsAgentWithAuthorization(big, agent, owner, 0, deadline, v, r, s);
    }

    // ---------- constructor ----------

    function test_constructor_rejectsZeroToken() public {
        vm.expectRevert(AevumPayHSK.ZeroAddress.selector);
        new AevumPayHSK(IERC20(address(0)));
    }

    // ---------- fuzz ----------

    function testFuzz_payExactAmountEscrows(uint256 amount) public {
        amount = bound(amount, 1, 100e6);
        bytes32 id = _invoice(amount, 0);
        vm.startPrank(buyer);
        token.approve(address(pay), amount);
        pay.pay(id, amount);
        vm.stopPrank();
        assertEq(token.balanceOf(address(pay)), amount);
        assertEq(pay.escrowTotal(), amount);
        assertTrue(pay.isPaid(id));
        _assertSolvent();
    }

    function testFuzz_disputeAppealSplitsBond(uint256 amount) public {
        amount = bound(amount, 1e6, 50e6);
        bytes32 id = _invoice(amount, 0);
        _pay(id, amount);
        vm.prank(buyer);
        pay.openDispute(id, "fuzz dispute");
        uint256 bond = pay.judgeBondFor(amount);
        vm.startPrank(judge);
        token.approve(address(pay), bond);
        pay.ruleDispute(id, true);
        vm.stopPrank();
        vm.prank(buyer);
        pay.appeal(id);
        // Money-in == money-out: buyer +amount + bond/2, creator + (bond - bond/2).
        assertEq(token.balanceOf(buyer), 100e6 + bond / 2);
        assertEq(token.balanceOf(merchant), bond - bond / 2);
        assertEq(token.balanceOf(address(pay)), 0);
        _assertSolvent();
    }
}
