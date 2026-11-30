// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayHSK} from "../src/AevumPayHSK.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";

/// @notice Deploys a SECOND AevumPayHSK instance backed by MockUSDC on HSK testnet (133).
///         Route C fallback (1 Dec 2026): the official testnet USDC 0x8FE3... has no
///         distribution channel (no faucet, no CCTP, no bridge route to that token),
///         and the Sepolia bridge route (Route A) is blocked because every Sepolia
///         ETH/USDC faucet is captcha- or login-gated. This instance exists ONLY so
///         the live payment flows (B.1-B.8) can be executed and filmed on-chain;
///         it is honestly labelled MOCK everywhere. It does NOT touch the primary
///         instance 0x5baa7c0495692c3b44b0376Bc788C27be029A698 (real testnet USDC).
///
///         MockUSDC is a full EIP-3009 stand-in (name "USD Coin", symbol "USDC",
///         6 decimals, EIP-712 domain ("USD Coin","2"), transferWithAuthorization /
///         receiveWithAuthorization) — the same code paths as the real token.
///
///   forge script script/DeployMock.s.sol --rpc-url hsk --broadcast --legacy \
///       --private-key $DEPLOYER_PK
///   Env: BUYER, JUDGE (flow wallet addresses to pre-fund with mock USDC).
contract DeployMock is Script {
    function run() external returns (MockUSDC mock, AevumPayHSK pay) {
        address buyer = vm.envAddress("BUYER");
        address judge = vm.envAddress("JUDGE");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        mock = new MockUSDC();
        mock.mint(deployer, 1_000e6);
        mock.mint(buyer, 1_000e6);
        mock.mint(judge, 1_000e6);
        pay = new AevumPayHSK(IERC20(address(mock)));
        vm.stopBroadcast();

        console.log("chainId    ", block.chainid);
        console.log("MockUSDC   ", address(mock));
        console.log("AevumPayHSK", address(pay));
        console.log("token()    ", address(pay.token()));
    }
}
