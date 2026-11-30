// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AevumPayHSK} from "../../src/AevumPayHSK.sol";
import {Signing} from "../Signing.sol";

interface IUSDC is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
}

/// @notice Runs AevumPayHSK against the REAL testnet USDC on a local fork of HSK testnet.
///         No funds needed: `deal` writes balances into the fork only.
///         Run with: forge test --match-path 'test/fork/*' --fork-url hsk
contract HSKForkTest is Test {
    IUSDC constant USDC = IUSDC(0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6);

    function test_realUsdc_domain() public view {
        assertEq(block.chainid, 133, "run with --fork-url hsk");
        assertEq(USDC.name(), "USD Coin");
        assertEq(USDC.symbol(), "USDC");
        assertEq(USDC.decimals(), 6);
        bytes32 expected = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("USD Coin"),
                keccak256("2"),
                uint256(133),
                address(USDC)
            )
        );
        assertEq(USDC.DOMAIN_SEPARATOR(), expected);
    }

    function test_realUsdc_humanPayWithAuthorization_endToEnd() public {
        address merchant = makeAddr("merchant");
        address judge = makeAddr("judge");
        (address buyer, uint256 key) = makeAddrAndKey("buyer");
        AevumPayHSK pay = new AevumPayHSK(USDC);
        deal(address(USDC), buyer, 10e6);

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(5e6, "fork invoice", 0, judge);

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(pay),
            value: 5e6,
            validAfter: 0,
            validBefore: deadline,
            nonce: pay.authorizationNonce(invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, key, USDC.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("relayer"));
        pay.payWithAuthorization(invoiceId, buyer, 0, deadline, v, r, s);

        // Escrowed, not paid out yet.
        assertEq(USDC.balanceOf(address(pay)), 5e6);
        assertEq(USDC.balanceOf(merchant), 0);
        assertEq(USDC.balanceOf(buyer), 5e6);
        assertTrue(pay.solvencyOk());

        // Release: payer confirms delivery.
        vm.prank(buyer);
        pay.confirmDelivery(invoiceId);
        assertEq(USDC.balanceOf(merchant), 5e6);
        assertEq(USDC.balanceOf(address(pay)), 0);
    }

    function test_realUsdc_disputeRoundTrip_endToEnd() public {
        address merchant = makeAddr("merchant");
        (address judge, ) = makeAddrAndKey("judge");
        (address buyer, ) = makeAddrAndKey("buyer");
        AevumPayHSK pay = new AevumPayHSK(USDC);
        deal(address(USDC), buyer, 10e6);
        deal(address(USDC), judge, 10e6);

        vm.prank(merchant);
        bytes32 invoiceId = pay.createInvoice(5e6, "fork dispute", 0, judge);

        vm.startPrank(buyer);
        USDC.approve(address(pay), 5e6);
        pay.pay(invoiceId, 5e6);
        vm.stopPrank();

        vm.prank(buyer);
        pay.openDispute(invoiceId, "fork dispute reason");

        uint256 bond = pay.judgeBondFor(5e6);
        vm.startPrank(judge);
        USDC.approve(address(pay), bond);
        pay.ruleDispute(invoiceId, true);
        vm.stopPrank();

        vm.warp(block.timestamp + 49 hours);
        pay.executeRuling(invoiceId);

        assertEq(USDC.balanceOf(merchant), 5e6 - 5e6 / 100);
        assertEq(USDC.balanceOf(judge), 10e6 + 5e6 / 100);
        assertTrue(pay.solvencyOk());
    }
}
