// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayHSK} from "../src/AevumPayHSK.sol";
import {Signing} from "../test/Signing.sol";

interface IERC3009Token is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice Runs the live-flow suite B.1-B.8 on the PRIMARY instance
///         0x5baa7c0495692c3b44b0376Bc788C27be029A698 with the OFFICIAL testnet USDC
///         0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6 (100 USDC received from HashKey
///         1 Dec 2026, tx 0xc99d2da0…798d34). Mirrors LiveFlowsMock.s.sol exactly.
///         Roles are THROWAWAY testnet-only wallets (keys in flows/keys/flow-wallets.json):
///           deployer = creator + agent owner + relayer
///           buyer    = pays B.1/B.2/B.5/B.7/B.8, confirms, disputes, appeals
///           judge    = rules B.7/B.8 (posts bonds from its own USDC)
///           agent    = calls payAsAgent (B.3); owner signs B.4
///         B.7 executeRuling is TIME-LOCKED 48h after the ruling (APPEAL_WINDOW);
///         this script rules the dispute and stops — execution is a follow-up.
///         B.8 appeal settles immediately (bond slashed on the spot).
///         Precondition: buyer funded 5.00 USDC, judge funded 0.50 USDC (from deployer).
///
///   forge script script/LiveFlowsPrimary.s.sol --rpc-url hsk --broadcast --legacy
///   Env: PAY (primary instance), TOKEN (official USDC), DEPLOYER_PK, BUYER_PK, JUDGE_PK, AGENT_PK.
contract LiveFlowsPrimary is Script {
    AevumPayHSK internal pay;
    IERC3009Token internal token;
    address internal deployer;
    address internal buyer;
    address internal judge;
    address internal agent;
    uint256 internal deployerPk;
    uint256 internal buyerPk;
    uint256 internal judgePk;
    uint256 internal agentPk;

    function run() external {
        pay = AevumPayHSK(vm.envAddress("PAY"));
        token = IERC3009Token(vm.envAddress("TOKEN"));
        deployerPk = vm.envUint("DEPLOYER_PK");
        buyerPk = vm.envUint("BUYER_PK");
        judgePk = vm.envUint("JUDGE_PK");
        agentPk = vm.envUint("AGENT_PK");
        deployer = vm.addr(deployerPk);
        buyer = vm.addr(buyerPk);
        judge = vm.addr(judgePk);
        agent = vm.addr(agentPk);
        require(address(pay.token()) == address(token), "PAY/TOKEN mismatch");
        require(pay.solvencyOk(), "not solvent at start");
        require(pay.escrowTotal() == 0 && pay.bondTotal() == 0, "primary not empty at start");
        require(token.balanceOf(buyer) >= 4_000_000, "buyer underfunded");
        require(token.balanceOf(judge) >= 200_000, "judge underfunded");

        // One-time approvals (buyer 10 USDC, judge 1 USDC bonds, owner 5 USDC agent pulls).
        vm.startBroadcast(buyerPk);
        token.approve(address(pay), 10_000_000);
        vm.stopBroadcast();
        vm.startBroadcast(judgePk);
        token.approve(address(pay), 1_000_000);
        vm.stopBroadcast();
        vm.startBroadcast(deployerPk);
        token.approve(address(pay), 5_000_000);
        vm.stopBroadcast();

        _flowB1();
        _flowB2();
        _flowB3();
        _flowB4();
        _flowB5();
        _flowB6();
        _flowB7();
        _flowB8();

        // Final state: only B.7 escrow (1.00) + B.7 bond (0.10) remain locked.
        console.log("final escrowTotal", pay.escrowTotal());
        console.log("final bondTotal", pay.bondTotal());
        console.log("final escrowBalance", pay.escrowBalance());
        require(pay.solvencyOk(), "insolvent at end");
        require(pay.escrowTotal() == 1_000_000, "unexpected escrowTotal");
        require(pay.bondTotal() == 100_000, "unexpected bondTotal");
        console.log("ALL FLOWS DONE");
    }

    function _flowB1() internal {
        bytes32 id = _create(deployerPk, 1_000_000, "B1 standard pay (primary)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 1_000_000);
        pay.confirmDelivery(id);
        vm.stopBroadcast();
        _check("B1", id, AevumPayHSK.Status.Released);
    }

    function _flowB2() internal {
        bytes32 id = _create(deployerPk, 500_000, "B2 gasless pay (primary)");
        (uint8 v, bytes32 r, bytes32 s) = _sign(buyerPk, id, 500_000);
        vm.startBroadcast(deployerPk);
        pay.payWithAuthorization(id, buyer, 0, block.timestamp + 1 hours, v, r, s);
        vm.stopBroadcast();
        vm.startBroadcast(buyerPk);
        pay.confirmDelivery(id);
        vm.stopBroadcast();
        _check("B2", id, AevumPayHSK.Status.Released);
    }

    function _flowB3() internal {
        vm.startBroadcast(deployerPk);
        pay.registerAgent("demo-agent", agent, 5_000_000, uint64(block.timestamp + 30 days));
        vm.stopBroadcast();
        bytes32 id = _create(deployerPk, 750_000, "B3 agent pay (primary)");
        vm.startBroadcast(agentPk);
        pay.payAsAgent(id, agent);
        vm.stopBroadcast();
        vm.startBroadcast(deployerPk); // payer is the agent owner
        pay.confirmDelivery(id);
        vm.stopBroadcast();
        _check("B3", id, AevumPayHSK.Status.Released);
        console.log("B3 agent spent", pay.spentOf(agent));
    }

    function _flowB4() internal {
        bytes32 id = _create(deployerPk, 600_000, "B4 agent gasless (primary)");
        (uint8 v, bytes32 r, bytes32 s) = _sign(deployerPk, id, 600_000);
        vm.startBroadcast(deployerPk);
        pay.payAsAgentWithAuthorization(id, agent, deployer, 0, block.timestamp + 1 hours, v, r, s);
        pay.confirmDelivery(id);
        vm.stopBroadcast();
        _check("B4", id, AevumPayHSK.Status.Released);
        console.log("B4 agent spent", pay.spentOf(agent));
    }

    function _flowB5() internal {
        bytes32 id = _create(deployerPk, 400_000, "B5 refund (primary)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 400_000);
        vm.stopBroadcast();
        vm.startBroadcast(deployerPk);
        pay.refund(id);
        vm.stopBroadcast();
        _check("B5", id, AevumPayHSK.Status.Refunded);
    }

    function _flowB6() internal {
        bytes32 id = _create(deployerPk, 300_000, "B6 cancel (primary)");
        vm.startBroadcast(deployerPk);
        pay.cancelInvoice(id);
        vm.stopBroadcast();
        _check("B6", id, AevumPayHSK.Status.Cancelled);
    }

    function _flowB7() internal {
        bytes32 id = _create(deployerPk, 1_000_000, "B7 dispute rule (primary)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 1_000_000);
        pay.openDispute(id, "primary dispute: goods not as described");
        vm.stopBroadcast();
        vm.startBroadcast(judgePk);
        pay.ruleDispute(id, true);
        vm.stopBroadcast();
        _check("B7", id, AevumPayHSK.Status.Disputed);
        console.log("B7 appealUntil", pay.invoiceOf(id).appealUntil);
        console.log("B7 bond", pay.invoiceOf(id).judgeBond);
    }

    function _flowB8() internal {
        bytes32 id = _create(deployerPk, 1_000_000, "B8 dispute appeal (primary)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 1_000_000);
        pay.openDispute(id, "primary dispute: never delivered");
        vm.stopBroadcast();
        vm.startBroadcast(judgePk);
        pay.ruleDispute(id, false);
        vm.stopBroadcast();
        vm.startBroadcast(buyerPk);
        pay.appeal(id);
        vm.stopBroadcast();
        _check("B8", id, AevumPayHSK.Status.Refunded);
    }

    function _create(uint256 pk, uint256 amount, string memory memo) internal returns (bytes32 id) {
        vm.startBroadcast(pk);
        id = pay.createInvoice(amount, memo, 0, judge);
        vm.stopBroadcast();
        console.log("created", vm.toString(id));
    }

    function _sign(uint256 pk, bytes32 invoiceId, uint256 amount)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: vm.addr(pk),
            to: address(pay),
            value: amount,
            validAfter: 0,
            validBefore: block.timestamp + 1 hours,
            nonce: pay.authorizationNonce(invoiceId)
        });
        (v, r, s) = Signing.signReceive(vm, pk, token.DOMAIN_SEPARATOR(), a);
    }

    function _check(string memory label, bytes32 id, AevumPayHSK.Status want) internal view {
        AevumPayHSK.Status got = pay.statusOf(id);
        console.log(label, "status", uint256(got));
        require(got == want, "unexpected status");
        require(pay.solvencyOk(), "insolvent");
    }
}
