// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Identity8004Stub} from "../src/Identity8004Stub.sol";

/// Minimal cheatcode surface so the test needs no external library.
interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function prank(address msgSender) external;
    function warp(uint256 newTimestamp) external;
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 privateKey) external pure returns (address);
    function expectRevert(bytes calldata revertData) external;
    function expectRevert() external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData) external;
    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
}

contract ReceiverOk {
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function registerSelf(Identity8004Stub reg) external returns (uint256) {
        return reg.register("ipfs://contract-agent");
    }
}

contract NoReceiver {
    function registerSelf(Identity8004Stub reg) external returns (uint256) {
        return reg.register();
    }
}

contract WalletStub1271 {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 digest, bytes memory sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s, uint8 v) = _split(sig);
        return ecrecover(digest, v, r, s) == signer ? bytes4(0x1626ba7e) : bytes4(0);
    }

    function _split(bytes memory sig) private pure returns (bytes32 r, bytes32 s, uint8 v) {
        require(sig.length == 65, "len");
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
    }
}

/// The stub against the official registry's behaviour (erc-8004/erc-8004-contracts b9e466c): registration sets the
/// wallet, every wallet change is logged, permissions are ERC-721's, the reserved key, the official EIP-712 domain.
contract Identity8004StubTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue);

    bytes32 constant METADATA_SET = keccak256("MetadataSet(uint256,string,string,bytes)");
    bytes32 constant TRANSFER = keccak256("Transfer(address,address,uint256)");
    bytes32 constant REGISTERED = keccak256("Registered(uint256,string,address)");

    Identity8004Stub reg;
    uint256 constant ALICE_PK = 0xA11CE;
    uint256 constant WALLET_PK = 0xB0B;
    address alice;
    address wallet;

    function setUp() public {
        reg = new Identity8004Stub();
        alice = vm.addr(ALICE_PK);
        wallet = vm.addr(WALLET_PK);
        vm.warp(1_800_000_000);
    }

    function _digest(uint256 agentId, address newWallet, address owner, uint256 deadline) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ERC8004IdentityRegistry"),
                keccak256("1"),
                block.chainid,
                address(reg)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("AgentWalletSet(uint256 agentId,address newWallet,address owner,uint256 deadline)"),
                agentId,
                newWallet,
                owner,
                deadline
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function _setWallet(uint256 id, address newWallet, uint256 pk) internal {
        uint256 deadline = block.timestamp + 60;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, _digest(id, newWallet, reg.ownerOf(id), deadline));
        vm.prank(reg.ownerOf(id));
        reg.setAgentWallet(id, newWallet, deadline, abi.encodePacked(r, s, v));
    }

    function testRegisterSetsTheRegistrantAsWalletAndLogsIt() public {
        vm.recordLogs();
        vm.prank(alice);
        uint256 a = reg.register("ipfs://agent-a");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        // Transfer (the mint), MetadataUpdate (the URI), Registered, MetadataSet(agentWallet, packed registrant)
        require(logs.length == 4, "four logs");
        require(logs[0].topics[0] == TRANSFER, "mint first");
        require(logs[2].topics[0] == REGISTERED, "registered");
        require(logs[3].topics[0] == METADATA_SET && logs[3].topics[2] == keccak256("agentWallet"), "wallet logged last");
        (string memory key, bytes memory value) = abi.decode(logs[3].data, (string, bytes));
        require(keccak256(bytes(key)) == keccak256("agentWallet") && keccak256(value) == keccak256(abi.encodePacked(alice)), "packed");

        vm.prank(alice);
        uint256 b = reg.register();
        require(a == 1 && b == 2, "ids start at 1");
        require(reg.ownerOf(a) == alice && reg.balanceOf(alice) == 2, "owner");
        require(keccak256(bytes(reg.tokenURI(a))) == keccak256("ipfs://agent-a"), "uri");
        require(reg.getAgentWallet(a) == alice && reg.getAgentWallet(b) == alice, "the registrant is the wallet");
        require(keccak256(reg.getMetadata(a, "agentWallet")) == keccak256(abi.encodePacked(alice)), "20 bytes");
    }

    function testRegisterWithMetadataRefusesTheReservedKey() public {
        Identity8004Stub.MetadataEntry[] memory m = new Identity8004Stub.MetadataEntry[](1);
        m[0] = Identity8004Stub.MetadataEntry("incomeWriter", abi.encode(address(0xC1)));
        vm.prank(alice);
        uint256 id = reg.register("x", m);
        require(keccak256(reg.getMetadata(id, "incomeWriter")) == keccak256(abi.encode(address(0xC1))), "entry");
        m[0] = Identity8004Stub.MetadataEntry("agentWallet", abi.encodePacked(address(0xBAD)));
        vm.prank(alice);
        vm.expectRevert(bytes("reserved key"));
        reg.register("x", m);
    }

    function testRegistrationByAContractNeedsTheReceiver() public {
        ReceiverOk ok = new ReceiverOk();
        uint256 id = ok.registerSelf(reg);
        require(reg.ownerOf(id) == address(ok) && reg.getAgentWallet(id) == address(ok), "contract agent");
        NoReceiver no = new NoReceiver();
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721InvalidReceiver.selector, address(no)));
        no.registerSelf(reg);
    }

    function testSetAgentWalletRequiresTheWalletsSignatureInTheOfficialDomain() public {
        vm.prank(alice);
        uint256 id = reg.register("x");
        uint256 deadline = block.timestamp + 60;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(WALLET_PK, _digest(id, wallet, alice, deadline));
        vm.prank(alice);
        vm.expectEmit(true, true, false, true);
        emit MetadataSet(id, "agentWallet", "agentWallet", abi.encodePacked(wallet));
        reg.setAgentWallet(id, wallet, deadline, abi.encodePacked(r, s, v));
        require(reg.getAgentWallet(id) == wallet, "wallet set");

        // a signature by someone else
        (v, r, s) = vm.sign(ALICE_PK, _digest(id, wallet, alice, deadline));
        vm.prank(alice);
        vm.expectRevert(bytes("invalid wallet sig"));
        reg.setAgentWallet(id, wallet, deadline, abi.encodePacked(r, s, v));

        // a caller who is not the owner, an operator or the approved address
        vm.prank(address(0xDEAD));
        vm.expectRevert(bytes("Not authorized"));
        reg.setAgentWallet(id, wallet, deadline, abi.encodePacked(r, s, v));

        // the zero wallet, a deadline gone, a deadline more than five minutes ahead
        vm.prank(alice);
        vm.expectRevert(bytes("bad wallet"));
        reg.setAgentWallet(id, address(0), deadline, "");
        vm.prank(alice);
        vm.expectRevert(bytes("expired"));
        reg.setAgentWallet(id, wallet, block.timestamp - 1, "");
        vm.prank(alice);
        vm.expectRevert(bytes("deadline too far"));
        reg.setAgentWallet(id, wallet, block.timestamp + 5 minutes + 1, "");

        // eip712Domain names the official domain
        (, string memory domainName, string memory version, uint256 chainId, address verifying,,) = reg.eip712Domain();
        require(keccak256(bytes(domainName)) == keccak256("ERC8004IdentityRegistry") && keccak256(bytes(version)) == keccak256("1"), "domain");
        require(chainId == block.chainid && verifying == address(reg), "domain chain");
    }

    function testContractWalletViaErc1271() public {
        WalletStub1271 w = new WalletStub1271(wallet);
        vm.prank(alice);
        uint256 id = reg.register("x");
        uint256 deadline = block.timestamp + 60;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(WALLET_PK, _digest(id, address(w), alice, deadline));
        vm.prank(alice);
        reg.setAgentWallet(id, address(w), deadline, abi.encodePacked(r, s, v));
        require(reg.getAgentWallet(id) == address(w), "1271 wallet");
    }

    function testUnsetAndTransferClearTheWalletAndLogAnEmptyValue() public {
        vm.prank(alice);
        uint256 id = reg.register("x");
        _setWallet(id, wallet, WALLET_PK);

        vm.prank(alice);
        vm.expectEmit(true, true, false, true);
        emit MetadataSet(id, "agentWallet", "agentWallet", "");
        reg.unsetAgentWallet(id);
        require(reg.getAgentWallet(id) == address(0) && reg.getMetadata(id, "agentWallet").length == 0, "unset");

        _setWallet(id, wallet, WALLET_PK);
        address bob = address(0xB0B0);
        vm.recordLogs();
        vm.prank(alice);
        reg.transferFrom(alice, bob, id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        // the clear is logged before the transfer
        require(logs.length == 2 && logs[0].topics[0] == METADATA_SET && logs[1].topics[0] == TRANSFER, "clear, then transfer");
        (, bytes memory value) = abi.decode(logs[0].data, (string, bytes));
        require(value.length == 0, "empty value");
        require(reg.ownerOf(id) == bob && reg.getAgentWallet(id) == address(0), "new owner, no wallet");
        require(reg.balanceOf(alice) == 0 && reg.balanceOf(bob) == 1, "balances");

        // a transfer logs the clear even when no wallet is set
        vm.recordLogs();
        vm.prank(bob);
        reg.transferFrom(bob, alice, id);
        logs = vm.getRecordedLogs();
        require(logs.length == 2 && logs[0].topics[0] == METADATA_SET, "logged again");
    }

    function testIsAuthorizedOrOwnerFollowsErc721Permissions() public {
        vm.prank(alice);
        uint256 id = reg.register("x");
        address operator = address(0x0905);
        address approved = address(0xA9905);
        address stranger = address(0x5157);
        require(reg.isAuthorizedOrOwner(alice, id), "owner");
        require(!reg.isAuthorizedOrOwner(stranger, id), "stranger");
        vm.prank(alice);
        reg.setApprovalForAll(operator, true);
        vm.prank(alice);
        reg.approve(approved, id);
        require(reg.isAuthorizedOrOwner(operator, id) && reg.isAuthorizedOrOwner(approved, id), "operator, approved");
        require(!reg.isAuthorizedOrOwner(address(0), id), "zero");
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721NonexistentToken.selector, uint256(99)));
        reg.isAuthorizedOrOwner(alice, 99);

        // the operator and the approved address may set metadata; a stranger may not
        vm.prank(operator);
        reg.setMetadata(id, "incomeWriter", abi.encode(stranger));
        vm.prank(approved);
        reg.setMetadata(id, "incomeWriter", abi.encode(stranger));
        vm.prank(stranger);
        vm.expectRevert(bytes("Not authorized"));
        reg.setMetadata(id, "incomeWriter", abi.encode(stranger));
        vm.prank(alice);
        vm.expectRevert(bytes("reserved key"));
        reg.setMetadata(id, "agentWallet", hex"00");
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721NonexistentToken.selector, uint256(99)));
        reg.setMetadata(99, "incomeWriter", hex"00");

        // an approval is cleared by a transfer
        vm.prank(alice);
        reg.transferFrom(alice, stranger, id);
        require(reg.getApproved(id) == address(0) && !reg.isAuthorizedOrOwner(approved, id), "approval cleared");
    }

    function testErc721Errors() public {
        vm.prank(alice);
        uint256 id = reg.register("x");
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721NonexistentToken.selector, uint256(7)));
        reg.ownerOf(7);
        vm.prank(address(0xDEAD));
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721InsufficientApproval.selector, address(0xDEAD), id));
        reg.transferFrom(alice, address(0xDEAD), id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721IncorrectOwner.selector, address(0xBEEF), id, alice));
        reg.transferFrom(address(0xBEEF), address(0xDEAD), id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721InvalidReceiver.selector, address(0)));
        reg.transferFrom(alice, address(0), id);
        vm.expectRevert(abi.encodeWithSelector(Identity8004Stub.ERC721InvalidOwner.selector, address(0)));
        reg.balanceOf(address(0));
    }

    function testSafeTransferToContractNeedsReceiver() public {
        vm.prank(alice);
        uint256 id = reg.register("x");
        ReceiverOk ok = new ReceiverOk();
        vm.prank(alice);
        reg.safeTransferFrom(alice, address(ok), id);
        require(reg.ownerOf(id) == address(ok), "receiver owns");

        vm.prank(address(ok));
        reg.transferFrom(address(ok), alice, id);
        vm.prank(alice);
        vm.expectRevert();
        reg.safeTransferFrom(alice, address(reg), id); // a contract without onERC721Received
    }

    function testInterfacesAndVersion() public view {
        require(reg.supportsInterface(0x01ffc9a7) && reg.supportsInterface(0x80ac58cd), "165, 721");
        require(reg.supportsInterface(0x5b5e139f) && reg.supportsInterface(0x49064906), "metadata, 4906");
        require(!reg.supportsInterface(0xffffffff), "not 0xffffffff");
        require(keccak256(bytes(reg.getVersion())) == keccak256("2.0.0-stub"), "version");
    }
}
