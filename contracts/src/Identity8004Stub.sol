// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title  Identity8004Stub — a LOCAL-CHAIN stand-in for the ERC-8004 Identity Registry
/// @notice Deployed only into local worlds (Anvil / forks). Public worlds attach the official registry (Sepolia
///         0x8004A818BFB912233c491871b3d84c89A494BD9e; mainnets 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432), and the stub
///         must never stand in for one.
///
///         Since 3.2.0 it behaves as the official registry does (erc-8004/erc-8004-contracts at b9e466c,
///         IdentityRegistryUpgradeable, getVersion 2.0.0) in everything a caller or a log reader can observe, so that a
///         local world exercises the same permissions, wallet authorization and change logs as a public one, and the
///         official Reputation Registry binds to it unchanged (it asks `isAuthorizedOrOwner` to refuse self-feedback):
///         - registration mints with ERC-721's safe-mint rules and sets the agent wallet to the registrant, logging
///           `MetadataSet(agentWallet, abi.encodePacked(registrant))` after `Registered`;
///         - `setAgentWallet` takes the new wallet's signature (ECDSA, else ERC-1271) over the official EIP-712 type in
///           the official domain name and version ("ERC8004IdentityRegistry", "1"), with a deadline at most five
///           minutes ahead, and logs the packed address; `unsetAgentWallet` and every transfer clear the wallet and log
///           an empty value (a transfer logs it before its `Transfer`);
///         - `agentWallet` is a reserved metadata key; metadata, the URI and the wallet are changed by the owner, an
///           operator of the owner or the agent's approved address; an unknown agent reverts with ERC-721's
///           `ERC721NonexistentToken`, as OpenZeppelin's implementation does.
///         Deliberate differences, documented in docs/world.md: agent ids start at 1 (the official registry's first id
///         is 0), the contract has no owner and cannot be upgraded, and its name and symbol say it is a stub.
interface IERC721ReceiverStub {
    function onERC721Received(address operator, address from, uint256 tokenId, bytes calldata data) external returns (bytes4);
}

contract Identity8004Stub {
    struct MetadataEntry {
        string metadataKey;
        bytes metadataValue;
    }

    // ERC-721 (OpenZeppelin's IERC721Errors)
    error ERC721InvalidOwner(address owner);
    error ERC721NonexistentToken(uint256 tokenId);
    error ERC721IncorrectOwner(address sender, uint256 tokenId, address owner);
    error ERC721InvalidReceiver(address receiver);
    error ERC721InsufficientApproval(address operator, uint256 tokenId);
    error ERC721InvalidApprover(address approver);
    error ERC721InvalidOperator(address operator);

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event MetadataUpdate(uint256 _tokenId);
    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);
    event MetadataSet(uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue);
    event URIUpdated(uint256 indexed agentId, string newURI, address indexed updatedBy);

    string public constant name = "Identity8004Stub";
    string public constant symbol = "AGENT-STUB";

    bytes32 private constant AGENT_WALLET_SET_TYPEHASH =
        keccak256("AgentWalletSet(uint256 agentId,address newWallet,address owner,uint256 deadline)");
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes4 private constant ERC1271_MAGICVALUE = 0x1626ba7e;
    uint256 private constant MAX_DEADLINE_DELAY = 5 minutes;
    bytes32 private constant RESERVED_AGENT_WALLET_KEY_HASH = keccak256("agentWallet");
    string private constant DOMAIN_NAME = "ERC8004IdentityRegistry";
    string private constant DOMAIN_VERSION = "1";

    uint256 private _nextId = 1;
    mapping(uint256 => address) private _owners;
    mapping(address => uint256) private _balances;
    mapping(uint256 => address) private _tokenApprovals;
    mapping(address => mapping(address => bool)) private _operatorApprovals;
    mapping(uint256 => string) private _tokenURIs;
    // agentId => metadataKey => metadataValue (includes "agentWallet", stored packed as the official registry does)
    mapping(uint256 => mapping(string => bytes)) private _metadata;

    // ------------------------------------------------------------------ registration

    function register() external returns (uint256 agentId) {
        agentId = _nextId++;
        _metadata[agentId]["agentWallet"] = abi.encodePacked(msg.sender);
        _safeMint(msg.sender, agentId);
        emit Registered(agentId, "", msg.sender);
        emit MetadataSet(agentId, "agentWallet", "agentWallet", abi.encodePacked(msg.sender));
    }

    function register(string memory agentURI) external returns (uint256 agentId) {
        agentId = _nextId++;
        _metadata[agentId]["agentWallet"] = abi.encodePacked(msg.sender);
        _safeMint(msg.sender, agentId);
        _setTokenURI(agentId, agentURI);
        emit Registered(agentId, agentURI, msg.sender);
        emit MetadataSet(agentId, "agentWallet", "agentWallet", abi.encodePacked(msg.sender));
    }

    function register(string memory agentURI, MetadataEntry[] memory metadata) external returns (uint256 agentId) {
        agentId = _nextId++;
        _metadata[agentId]["agentWallet"] = abi.encodePacked(msg.sender);
        _safeMint(msg.sender, agentId);
        _setTokenURI(agentId, agentURI);
        emit Registered(agentId, agentURI, msg.sender);
        emit MetadataSet(agentId, "agentWallet", "agentWallet", abi.encodePacked(msg.sender));
        for (uint256 i; i < metadata.length; i++) {
            require(keccak256(bytes(metadata[i].metadataKey)) != RESERVED_AGENT_WALLET_KEY_HASH, "reserved key");
            _metadata[agentId][metadata[i].metadataKey] = metadata[i].metadataValue;
            emit MetadataSet(agentId, metadata[i].metadataKey, metadata[i].metadataKey, metadata[i].metadataValue);
        }
    }

    // ------------------------------------------------------------------ metadata and URI

    function getMetadata(uint256 agentId, string memory metadataKey) external view returns (bytes memory) {
        return _metadata[agentId][metadataKey];
    }

    function setMetadata(uint256 agentId, string memory metadataKey, bytes memory metadataValue) external {
        address agentOwner = _owners[agentId];
        require(
            msg.sender == agentOwner || isApprovedForAll(agentOwner, msg.sender) || msg.sender == getApproved(agentId),
            "Not authorized"
        );
        require(keccak256(bytes(metadataKey)) != RESERVED_AGENT_WALLET_KEY_HASH, "reserved key");
        _metadata[agentId][metadataKey] = metadataValue;
        emit MetadataSet(agentId, metadataKey, metadataKey, metadataValue);
    }

    function setAgentURI(uint256 agentId, string calldata newURI) external {
        address owner = ownerOf(agentId);
        require(
            msg.sender == owner || isApprovedForAll(owner, msg.sender) || msg.sender == getApproved(agentId),
            "Not authorized"
        );
        _setTokenURI(agentId, newURI);
        emit URIUpdated(agentId, newURI, msg.sender);
    }

    function tokenURI(uint256 agentId) external view returns (string memory) {
        _requireOwned(agentId);
        return _tokenURIs[agentId];
    }

    // ------------------------------------------------------------------ agent wallet

    function getAgentWallet(uint256 agentId) external view returns (address) {
        return address(bytes20(_metadata[agentId]["agentWallet"]));
    }

    function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes calldata signature) external {
        address owner = ownerOf(agentId);
        require(
            msg.sender == owner || isApprovedForAll(owner, msg.sender) || msg.sender == getApproved(agentId),
            "Not authorized"
        );
        require(newWallet != address(0), "bad wallet");
        require(block.timestamp <= deadline, "expired");
        require(deadline <= block.timestamp + MAX_DEADLINE_DELAY, "deadline too far");

        bytes32 structHash = keccak256(abi.encode(AGENT_WALLET_SET_TYPEHASH, agentId, newWallet, owner, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), structHash));

        // ECDSA first (EOAs), then ERC-1271 (contract wallets), as the official registry does
        if (_tryRecover(digest, signature) != newWallet) {
            (bool ok, bytes memory res) =
                newWallet.staticcall(abi.encodeWithSelector(ERC1271_MAGICVALUE, digest, signature));
            require(ok && res.length >= 32 && abi.decode(res, (bytes4)) == ERC1271_MAGICVALUE, "invalid wallet sig");
        }

        _metadata[agentId]["agentWallet"] = abi.encodePacked(newWallet);
        emit MetadataSet(agentId, "agentWallet", "agentWallet", abi.encodePacked(newWallet));
    }

    function unsetAgentWallet(uint256 agentId) external {
        address owner = ownerOf(agentId);
        require(
            msg.sender == owner || isApprovedForAll(owner, msg.sender) || msg.sender == getApproved(agentId),
            "Not authorized"
        );
        _metadata[agentId]["agentWallet"] = "";
        emit MetadataSet(agentId, "agentWallet", "agentWallet", "");
    }

    /// @notice EIP-5267: the domain `setAgentWallet` signatures are made in (the official name and version, this chain
    ///         and this contract).
    function eip712Domain()
        external
        view
        returns (
            bytes1 fields,
            string memory domainName,
            string memory version,
            uint256 chainId,
            address verifyingContract,
            bytes32 salt,
            uint256[] memory extensions
        )
    {
        return (hex"0f", DOMAIN_NAME, DOMAIN_VERSION, block.chainid, address(this), bytes32(0), new uint256[](0));
    }

    function _domainSeparator() private view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256(bytes(DOMAIN_NAME)), keccak256(bytes(DOMAIN_VERSION)), block.chainid, address(this))
        );
    }

    /// @dev OpenZeppelin's ECDSA.tryRecover for a 65-byte signature: the zero address for any malformed signature, a
    ///      high `s` or a failed recovery.
    function _tryRecover(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        return ecrecover(digest, v, r, s);
    }

    // ------------------------------------------------------------------ permissions

    /// @notice Whether `spender` is the agent's owner, an operator of the owner or the agent's approved address: the
    ///         official Reputation Registry refuses feedback from such an account. Reverts for an unknown agent.
    function isAuthorizedOrOwner(address spender, uint256 agentId) external view returns (bool) {
        address owner = ownerOf(agentId);
        return spender != address(0)
            && (owner == spender || isApprovedForAll(owner, spender) || _tokenApprovals[agentId] == spender);
    }

    function getVersion() external pure returns (string memory) {
        return "2.0.0-stub";
    }

    // ------------------------------------------------------------------ ERC-721 (OpenZeppelin 5's rules)

    function balanceOf(address owner) external view returns (uint256) {
        if (owner == address(0)) revert ERC721InvalidOwner(address(0));
        return _balances[owner];
    }

    function ownerOf(uint256 agentId) public view returns (address) {
        return _requireOwned(agentId);
    }

    function approve(address to, uint256 agentId) external {
        address owner = _requireOwned(agentId);
        if (owner != msg.sender && !isApprovedForAll(owner, msg.sender)) revert ERC721InvalidApprover(msg.sender);
        _tokenApprovals[agentId] = to;
        emit Approval(owner, to, agentId);
    }

    function getApproved(uint256 agentId) public view returns (address) {
        _requireOwned(agentId);
        return _tokenApprovals[agentId];
    }

    function setApprovalForAll(address operator, bool approved) external {
        if (operator == address(0)) revert ERC721InvalidOperator(operator);
        _operatorApprovals[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function isApprovedForAll(address owner, address operator) public view returns (bool) {
        return _operatorApprovals[owner][operator];
    }

    function transferFrom(address from, address to, uint256 agentId) public {
        if (to == address(0)) revert ERC721InvalidReceiver(address(0));
        address owner = _owners[agentId];
        if (owner == address(0)) revert ERC721NonexistentToken(agentId);
        if (msg.sender != owner && !isApprovedForAll(owner, msg.sender) && _tokenApprovals[agentId] != msg.sender) {
            revert ERC721InsufficientApproval(msg.sender, agentId);
        }
        if (owner != from) revert ERC721IncorrectOwner(from, agentId, owner);
        // the official registry clears the wallet, and logs it, before the transfer itself
        _metadata[agentId]["agentWallet"] = "";
        emit MetadataSet(agentId, "agentWallet", "agentWallet", "");
        delete _tokenApprovals[agentId];
        unchecked {
            _balances[from] -= 1;
            _balances[to] += 1;
        }
        _owners[agentId] = to;
        emit Transfer(from, to, agentId);
    }

    function safeTransferFrom(address from, address to, uint256 agentId) external {
        safeTransferFrom(from, to, agentId, "");
    }

    function safeTransferFrom(address from, address to, uint256 agentId, bytes memory data) public {
        transferFrom(from, to, agentId);
        _checkOnERC721Received(msg.sender, from, to, agentId, data);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 // ERC-165
            || interfaceId == 0x80ac58cd // ERC-721
            || interfaceId == 0x5b5e139f // ERC-721 metadata
            || interfaceId == 0x49064906; // ERC-4906 (ERC721URIStorage)
    }

    function _requireOwned(uint256 agentId) private view returns (address owner) {
        owner = _owners[agentId];
        if (owner == address(0)) revert ERC721NonexistentToken(agentId);
    }

    function _safeMint(address to, uint256 agentId) private {
        unchecked {
            _balances[to] += 1;
        }
        _owners[agentId] = to;
        emit Transfer(address(0), to, agentId);
        _checkOnERC721Received(msg.sender, address(0), to, agentId, "");
    }

    function _setTokenURI(uint256 agentId, string memory uri) private {
        _tokenURIs[agentId] = uri;
        emit MetadataUpdate(agentId);
    }

    /// @dev OpenZeppelin's ERC721Utils.checkOnERC721Received: a contract recipient must return the selector.
    function _checkOnERC721Received(address operator, address from, address to, uint256 agentId, bytes memory data) private {
        if (to.code.length == 0) return;
        try IERC721ReceiverStub(to).onERC721Received(operator, from, agentId, data) returns (bytes4 retval) {
            if (retval != IERC721ReceiverStub.onERC721Received.selector) revert ERC721InvalidReceiver(to);
        } catch (bytes memory reason) {
            if (reason.length == 0) revert ERC721InvalidReceiver(to);
            assembly ("memory-safe") {
                revert(add(32, reason), mload(reason))
            }
        }
    }
}
