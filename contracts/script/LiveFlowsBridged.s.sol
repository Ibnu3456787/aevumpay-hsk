// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayHSK} from "../src/AevumPayHSK.sol";

/// @notice Runs the live-flow suite on the BRIDGED-USDC instance
///         (Route A, 1 Dec 2026). Same flows as LiveFlowsMock, EXCEPT B.2 and B.4
///         are SKIPPED: the standard OptimismMintableERC20 bridged token has NO
///         EIP-3009 (verified: no receiveWithAuthorization / transferWithAuthorization
///         / DOMAIN_SEPARATOR in its bytecode), so payWithAuthorization and
///         payAsAgentWithAuthorization would revert. The gasless flows stay
///         live-proven on the mock instance (full EIP-3009) and are covered by
///         fork tests against the real token logic. All other flows (B.1, B.3,
///         B.5, B.6, B.7, B.8) use plain approve/transferFrom and run here.
///         Amounts are RAW units (1_000_000 = 1 USDC at 6 decimals); the token
///         reports 18 decimals but raw amounts are 1:1 with Sepolia USDC.
///         Roles are the same THROWAWAY testnet-only wallets as the mock run
///         (keys in ~/workspace/hsk-hackathon/flows/keys/flow-wallets.json).
///         B.7 executeRuling is TIME-LOCKED 48h after the ruling (APPEAL_WINDOW);
///         this script rules the dispute and stops — execution is a follow-up.
///         B.8 appeal settles immediately (bond slashed on the spot).
///
///   forge script script/LiveFlowsBridged.s.sol --rpc-url hsk --broadcast --legacy
///   Env: PAY (bridged instance), TOKEN (bridged USDC), DEPLOYER_PK, BUYER_PK, JUDGE_PK, AGENT_PK.
contract LiveFlowsBridged is Script {
    AevumPayHSK internal pay;
    IERC20 internal token;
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
        token = IERC20(vm.envAddress("TOKEN"));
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

        // One-time approvals (buyer 5 USDC, judge 1 USDC bonds, owner 5 USDC agent pulls).
        vm.startBroadcast(buyerPk);
        token.approve(address(pay), 5_000_000);
        vm.stopBroadcast();
        vm.startBroadcast(judgePk);
        token.approve(address(pay), 1_000_000);
        vm.stopBroadcast();
        vm.startBroadcast(deployerPk);
        token.approve(address(pay), 5_000_000);
        vm.stopBroadcast();

        _flowB1();
        // B.2 SKIPPED — bridged token has no EIP-3009 (see header).
        console.log("B2 SKIPPED no-EIP-3009-on-bridged-token");
        _flowB3();
        // B.4 SKIPPED — bridged token has no EIP-3009 (see header).
        console.log("B4 SKIPPED no-EIP-3009-on-bridged-token");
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
        bytes32 id = _create(deployerPk, 1_000_000, "B1 standard pay (bridged)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 1_000_000);
        pay.confirmDelivery(id);
        vm.stopBroadcast();
        _check("B1", id, AevumPayHSK.Status.Released);
    }

    function _flowB3() internal {
        vm.startBroadcast(deployerPk);
        pay.registerAgent("demo-agent", agent, 5_000_000, uint64(block.timestamp + 30 days));
        vm.stopBroadcast();
        bytes32 id = _create(deployerPk, 750_000, "B3 agent pay (bridged)");
        vm.startBroadcast(agentPk);
        pay.payAsAgent(id, agent);
        vm.stopBroadcast();
        vm.startBroadcast(deployerPk); // payer is the agent owner
        pay.confirmDelivery(id);
        vm.stopBroadcast();
        _check("B3", id, AevumPayHSK.Status.Released);
        console.log("B3 agent spent", pay.spentOf(agent));
    }

    function _flowB5() internal {
        bytes32 id = _create(deployerPk, 400_000, "B5 refund (bridged)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 400_000);
        vm.stopBroadcast();
        vm.startBroadcast(deployerPk);
        pay.refund(id);
        vm.stopBroadcast();
        _check("B5", id, AevumPayHSK.Status.Refunded);
    }

    function _flowB6() internal {
        bytes32 id = _create(deployerPk, 300_000, "B6 cancel (bridged)");
        vm.startBroadcast(deployerPk);
        pay.cancelInvoice(id);
        vm.stopBroadcast();
        _check("B6", id, AevumPayHSK.Status.Cancelled);
    }

    function _flowB7() internal {
        bytes32 id = _create(deployerPk, 1_000_000, "B7 dispute rule (bridged)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 1_000_000);
        pay.openDispute(id, "bridged dispute: goods not as described");
        vm.stopBroadcast();
        vm.startBroadcast(judgePk);
        pay.ruleDispute(id, true);
        vm.stopBroadcast();
        _check("B7", id, AevumPayHSK.Status.Disputed);
        console.log("B7 appealUntil", pay.invoiceOf(id).appealUntil);
        console.log("B7 bond", pay.invoiceOf(id).judgeBond);
    }

    function _flowB8() internal {
        bytes32 id = _create(deployerPk, 1_000_000, "B8 dispute appeal (bridged)");
        vm.startBroadcast(buyerPk);
        pay.pay(id, 1_000_000);
        pay.openDispute(id, "bridged dispute: never delivered");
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

    function _check(string memory label, bytes32 id, AevumPayHSK.Status want) internal view {
        AevumPayHSK.Status got = pay.statusOf(id);
        console.log(label, "status", uint256(got));
        require(got == want, "unexpected status");
        require(pay.solvencyOk(), "insolvent");
    }
}
