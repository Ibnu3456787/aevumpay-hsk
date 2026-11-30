// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayHSK} from "../src/AevumPayHSK.sol";

/// @notice Deploys a THIRD AevumPayHSK instance backed by BRIDGED USDC on HSK testnet (133).
///         Route A (1 Dec 2026): 10 Sepolia USDC (Circle faucet) were bridged via the
///         official OP-Stack L1StandardBridge (Sepolia 0xC8331F01...) to HSK testnet.
///         The L2 token 0xe5859ffc78f08b4e02217077e7bfa7a54d767a48 was deployed via the
///         OptimismMintableERC20Factory predeploy (0x4200...0012); its l1Token() is the
///         Sepolia USDC and its bridge() is the L2StandardBridge (0x4200...0010).
///         This is REAL USDC (locked 1:1 on Sepolia) — NOT the official HSK testnet
///         USDC 0x8FE3... (which has no distribution channel) and NOT a mock.
///         Honest limitation (verified on-chain): the standard OptimismMintableERC20
///         reports 18 decimals and does NOT implement EIP-3009, so the gasless flows
///         B.2/B.4 cannot run on this instance — they stay live-proven on the mock
///         instance. Amounts below are RAW units (10,000,000 = 10 USDC at 6 decimals).
///         It does NOT touch the primary instance 0x5baa... (official testnet USDC)
///         or the mock instance 0x1Ae9... (MockUSDC).
///
///   forge script script/DeployBridged.s.sol --rpc-url hsk --broadcast --legacy \
///       --private-key $DEPLOYER_PK
///   Env: BUYER, JUDGE (flow wallet addresses to fund with bridged USDC).
contract DeployBridged is Script {
    address internal constant BRIDGED_USDC = 0xE5859Ffc78F08B4e02217077E7BFA7a54d767a48;

    function run() external returns (AevumPayHSK pay) {
        address buyer = vm.envAddress("BUYER");
        address judge = vm.envAddress("JUDGE");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        IERC20 token = IERC20(BRIDGED_USDC);
        require(token.balanceOf(deployer) == 10_000_000, "deployer must hold 10 bridged USDC");
        pay = new AevumPayHSK(token);
        token.transfer(buyer, 5_000_000);
        token.transfer(judge, 1_000_000);
        vm.stopBroadcast();

        console.log("chainId    ", block.chainid);
        console.log("BridgedUSDC", BRIDGED_USDC);
        console.log("AevumPayHSK", address(pay));
        console.log("token()    ", address(pay.token()));
        console.log("buyer funded", token.balanceOf(buyer));
        console.log("judge funded", token.balanceOf(judge));
        console.log("deployer left", token.balanceOf(deployer));
    }
}
