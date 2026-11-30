// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IAIDRegistryStateLike, IERC8004OwnerOfLike} from "./FogaIdentityVerifier.sol";

/// @title  FogaIdentityEvaluator — an ERC-8507 evaluator: the subject is an account that holds an ERC-8004 identity
/// @notice The module of a PREDICATE list (`IAAFEvaluator`) whose members are the accounts that own an agent identity
///         in the world's ERC-8004 registry — FOGA's default admission rests on it (docs/admission.md). The two
///         registries are fixed at deployment (the locked world's) and never taken from the caller; the evaluator
///         reads them and nothing else, and never the content of anything.
///
///         The subject is bound first: it must be an `aaf.subject.account` reference on this chain (zero namespace,
///         the address left-padded). The account presents its identity by evidence (`abi.encode(agentId)`) or, with
///         empty evidence, by its ERC-8434 anchor: the agent its binding names in this registry. A member is an
///         account that presents an agent it owns; an account that presents none is not one (as an unpresented
///         credential is not, in the ERC's case A). The identity is valid when the registry says this account owns
///         that agent — an id is never trusted for being non-zero: agent 0 is an agent like any other, and a
///         missing agent is nobody's.
///
///         Results, as ERC-8507 asks of an evaluator (section 7): MATCH when every condition of the rule holds;
///         NO_MATCH when a condition is shown not to hold (no identity presented, an agent owned by another account
///         or by nobody, an anchor that is not ACTIVE, an anchor bound to another identity); UNDETERMINED when the
///         question cannot be settled here (another kind of subject, another chain, malformed evidence, a rule this
///         evaluator does not define, a registry that does not answer). `validUntil` is always 0: an identity can be
///         transferred and an anchor can go stale at any time, so a result holds for the call that asked.
///
///         Rules (`criteria.rule`): "registered" — the account owns the agent; "active" — and its ERC-8434 anchor is
///         ACTIVE; "bound" — and the anchor's binding names this registry and this agent.
contract FogaIdentityEvaluator {
    /// @dev ERC-8507 `Match`.
    uint8 public constant UNDETERMINED = 0;
    uint8 public constant MATCH = 1;
    uint8 public constant NO_MATCH = 2;

    bytes32 public constant RULE_REGISTERED = "registered";
    bytes32 public constant RULE_ACTIVE = "active";
    bytes32 public constant RULE_BOUND = "bound";

    /// @dev keccak256("aaf.subject.account"), ERC-8507 section 3.
    bytes32 public constant KIND_ACCOUNT = keccak256("aaf.subject.account");
    /// @dev ERC-8434 `State.ACTIVE`.
    uint8 public constant AID_ACTIVE = 1;
    /// @dev Bumped when the logic changes in a way that can change a result.
    bytes32 public constant VERSION = keccak256("FogaIdentityEvaluator.v1");

    bytes32 public constant R_IDENTITY_OWNED = "IDENTITY_OWNED";
    bytes32 public constant R_IDENTITY_NOT_OWNED = "IDENTITY_NOT_OWNED";
    bytes32 public constant R_ANCHOR_NOT_ACTIVE = "ANCHOR_NOT_ACTIVE";
    bytes32 public constant R_ANCHOR_BOUND_ELSEWHERE = "ANCHOR_BOUND_ELSEWHERE";
    bytes32 public constant R_IDENTITY_NOT_PRESENTED = "IDENTITY_NOT_PRESENTED";
    bytes32 public constant R_SUBJECT_UNSUPPORTED = "SUBJECT_UNSUPPORTED";
    bytes32 public constant R_EVIDENCE_MALFORMED = "EVIDENCE_MALFORMED";
    bytes32 public constant R_RULE_UNKNOWN = "RULE_UNKNOWN";
    bytes32 public constant R_SOURCE_UNAVAILABLE = "SOURCE_UNAVAILABLE";

    bytes4 private constant IERC165_ID = 0x01ffc9a7;
    /// @dev `IAAFEvaluator` (assets/erc-8507/vectors/interfaces.json).
    bytes4 private constant IAAF_EVALUATOR_ID = 0x5adb69b7;

    /// @notice The ERC-8004 identity registry whose agents this evaluator recognizes.
    address public immutable identityRegistry;
    /// @notice The ERC-8434 registry whose anchors it reads.
    address public immutable aidRegistry;

    error ZeroAddress();

    constructor(address identityRegistry_, address aidRegistry_) {
        if (identityRegistry_ == address(0) || aidRegistry_ == address(0)) revert ZeroAddress();
        identityRegistry = identityRegistry_;
        aidRegistry = aidRegistry_;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == IERC165_ID || interfaceId == IAAF_EVALUATOR_ID;
    }

    /// @notice `IAAFEvaluator.configHash`: what a criteria registration pins besides the code — the two registries.
    function configHash() external view returns (bytes32) {
        return keccak256(abi.encode(VERSION, block.chainid, identityRegistry, aidRegistry));
    }

    /// @notice `IAAFEvaluator.evaluate`. `subject` is `(kind, chainId, namespace, id)`; `request` is not read (the guard
    ///         decides the presenter's standing); `evidence` is `abi.encode(uint256 agentId)`, or empty to present the
    ///         agent the account's ERC-8434 anchor is bound to.
    /// @return result UNDETERMINED (0), MATCH (1) or NO_MATCH (2)
    /// @return reason one of this contract's R_ codes
    /// @return validUntil always 0: the result holds for this call only
    /// @return basis keccak256(abi.encode(identityRegistry, agentId, account, rule)) when a registry was read, else 0
    function evaluate(
        bytes32, /* listId */
        bytes32 rule,
        Subject calldata subject,
        RequestLike calldata, /* request */
        bytes calldata evidence
    ) external view returns (uint8 result, bytes32 reason, uint64 validUntil, bytes32 basis) {
        if (rule != RULE_REGISTERED && rule != RULE_ACTIVE && rule != RULE_BOUND) return (UNDETERMINED, R_RULE_UNKNOWN, 0, 0);
        // the subject is bound first: an account on this chain, nothing else
        if (subject.kind != KIND_ACCOUNT || subject.chainId != block.chainid || subject.namespace != address(0) || uint256(subject.id) >> 160 != 0) {
            return (UNDETERMINED, R_SUBJECT_UNSUPPORTED, 0, 0);
        }
        address account = address(uint160(uint256(subject.id)));
        uint256 agentId;
        bool ok;
        bytes memory ret;
        if (evidence.length == 32) {
            agentId = abi.decode(evidence, (uint256));
        } else if (evidence.length == 0) {
            // presented by the anchor: the agent its binding names in this registry, or none
            (ok, ret) = aidRegistry.staticcall(abi.encodeWithSelector(IAIDRegistryStateLike.bindingOf.selector, account));
            if (!ok || ret.length != 96) return (UNDETERMINED, R_SOURCE_UNAVAILABLE, 0, 0);
            (address boundRegistry, uint256 boundAgent,) = abi.decode(ret, (address, uint256, uint64));
            if (boundRegistry != identityRegistry) return (NO_MATCH, R_IDENTITY_NOT_PRESENTED, 0, keccak256(abi.encode(identityRegistry, account, rule)));
            agentId = boundAgent;
        } else {
            return (UNDETERMINED, R_EVIDENCE_MALFORMED, 0, 0);
        }
        basis = keccak256(abi.encode(identityRegistry, agentId, account, rule));
        // registered: the account owns the agent in the locked registry; a token that does not exist is nobody's
        (ok, ret) = identityRegistry.staticcall(abi.encodeWithSelector(IERC8004OwnerOfLike.ownerOf.selector, agentId));
        if (!ok) {
            // a registry that holds code answers; a revert of ownerOf is ERC-721's "no such token"
            if (identityRegistry.code.length == 0) return (UNDETERMINED, R_SOURCE_UNAVAILABLE, 0, 0);
            return (NO_MATCH, R_IDENTITY_NOT_OWNED, 0, basis);
        }
        if (ret.length != 32) return (UNDETERMINED, R_SOURCE_UNAVAILABLE, 0, 0);
        if (abi.decode(ret, (address)) != account) return (NO_MATCH, R_IDENTITY_NOT_OWNED, 0, basis);
        if (rule == RULE_REGISTERED) return (MATCH, R_IDENTITY_OWNED, 0, basis);
        // active: the account's anchor is ACTIVE in the locked ERC-8434 registry
        (ok, ret) = aidRegistry.staticcall(abi.encodeWithSelector(IAIDRegistryStateLike.state.selector, account));
        if (!ok || ret.length != 32) return (UNDETERMINED, R_SOURCE_UNAVAILABLE, 0, 0);
        if (abi.decode(ret, (uint256)) != AID_ACTIVE) return (NO_MATCH, R_ANCHOR_NOT_ACTIVE, 0, basis);
        if (rule == RULE_ACTIVE) return (MATCH, R_IDENTITY_OWNED, 0, basis);
        // bound: the anchor's binding names this registry and this very agent
        (ok, ret) = aidRegistry.staticcall(abi.encodeWithSelector(IAIDRegistryStateLike.bindingOf.selector, account));
        if (!ok || ret.length != 96) return (UNDETERMINED, R_SOURCE_UNAVAILABLE, 0, 0);
        (address boundRegistry, uint256 boundAgent,) = abi.decode(ret, (address, uint256, uint64));
        if (boundRegistry != identityRegistry || boundAgent != agentId) return (NO_MATCH, R_ANCHOR_BOUND_ELSEWHERE, 0, basis);
        return (MATCH, R_IDENTITY_OWNED, 0, basis);
    }

    /// @dev ERC-8507 `SubjectRef`, field for field.
    struct Subject {
        bytes32 kind;
        uint256 chainId;
        address namespace;
        bytes32 id;
    }

    /// @dev ERC-8507 `Request`, field for field (consumer, action, context, presenter, controller).
    struct RequestLike {
        address consumer;
        bytes32 action;
        bytes32 context;
        address presenter;
        address controller;
    }
}
