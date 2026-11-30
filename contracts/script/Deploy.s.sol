// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayHSK} from "../src/AevumPayHSK.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";

/// @notice Deploys AevumPayHSK.
///   - HSK testnet (133): uses the real testnet USDC 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6.
///   - `make anvil` (chain 31337) only: deploys MockUSDC first and mints 1,000 to the deployer.
///   - Anywhere else it stops, rather than deploy a token anyone can mint.
///
///   DO NOT RUN until the deployer wallet is funded (faucet: 0.1 HSK is enough
///   at ~1 gwei; the faucet only drips once per 24h per address).
///
///   forge script script/Deploy.s.sol --rpc-url hsk --broadcast --legacy --account deployer
contract Deploy is Script {
    address constant HSK_TESTNET_USDC = 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6;
    uint256 constant ANVIL_CHAIN = 31337;

    function run() external returns (AevumPayHSK pay, address token) {
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        if (HSK_TESTNET_USDC.code.length > 0) {
            token = HSK_TESTNET_USDC;
        } else {
            require(
                block.chainid == ANVIL_CHAIN,
                "testnet USDC not found on this chain. Check the RPC (HSK testnet is 133)."
            );
            MockUSDC mock = new MockUSDC();
            mock.mint(deployer, 1_000e6);
            token = address(mock);
        }
        pay = new AevumPayHSK(IERC20(token));
        vm.stopBroadcast();

        console.log("chainId    ", block.chainid);
        console.log("token      ", token);
        console.log("AevumPayHSK", address(pay));
    }
}
