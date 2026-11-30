// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {FogaIdentityEvaluator} from "../src/FogaIdentityEvaluator.sol";
import {Identity8004Stub} from "../src/Identity8004Stub.sol";

/// Minimal cheatcode surface so the test needs no external library.
interface Vm {
    function prank(address msgSender) external;
    function chainId(uint256 newChainId) external;
}

/// An ERC-8434 registry surface with settable state and binding.
contract AIDMockE {
    struct Binding {
        address registry;
        uint256 agentId;
        uint64 boundAt;
    }

    mapping(address => uint8) private _state;
    mapping(address => Binding) private _binding;

    function set(address anchor, uint8 state_, address registry, uint256 agentId) external {
        _state[anchor] = state_;
        _binding[anchor] = Binding(registry, agentId, uint64(block.timestamp));
    }

    function state(address anchor) external view returns (uint8) {
        return _state[anchor];
    }

    function bindingOf(address anchor) external view returns (Binding memory) {
        return _binding[anchor];
    }
}

/// A registry whose reads revert: the evaluator's dependency failing.
contract AIDBrokenE {
    function state(address) external pure returns (uint8) {
        revert("down");
    }

    function bindingOf(address) external pure returns (AIDMockE.Binding memory) {
        revert("down");
    }
}

/// An ERC-8004 registry that numbers its agents from 0, as a registry may: agent 0 is an agent like any other.
contract ZeroBasedIdentity {
    mapping(uint256 => address) private _owner;
    uint256 private _next;

    function register() external returns (uint256 agentId) {
        agentId = _next++;
        _owner[agentId] = msg.sender;
    }

    function ownerOf(uint256 agentId) external view returns (address) {
        address o = _owner[agentId];
        require(o != address(0), "no such agent");
        return o;
    }
}

contract FogaIdentityEvaluatorTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint8 constant UNDETERMINED = 0;
    uint8 constant MATCH = 1;
    uint8 constant NO_MATCH = 2;

    bytes32 constant REGISTERED = "registered";
    bytes32 constant ACTIVE = "active";
    bytes32 constant BOUND = "bound";

    Identity8004Stub identity;
    AIDMockE aid;
    FogaIdentityEvaluator evaluator;

    address cell = address(0xCE11);
    address operator = address(0x0bE4);
    address other = address(0x07e8);
    uint256 agentId;
    uint256 otherAgent;

    function setUp() public {
        identity = new Identity8004Stub();
        aid = new AIDMockE();
        evaluator = new FogaIdentityEvaluator(address(identity), address(aid));
        vm.prank(cell);
        agentId = identity.register();
        vm.prank(other);
        otherAgent = identity.register();
        aid.set(cell, 1, address(identity), agentId); // ACTIVE, bound to its own identity
    }

    function _subject(address account) internal view returns (FogaIdentityEvaluator.Subject memory) {
        return FogaIdentityEvaluator.Subject(keccak256("aaf.subject.account"), block.chainid, address(0), bytes32(uint256(uint160(account))));
    }

    function _request() internal pure returns (FogaIdentityEvaluator.RequestLike memory r) {
        return r;
    }

    function _eval(FogaIdentityEvaluator ev, bytes32 rule, address account, bytes memory evidence) internal view returns (uint8 result, bytes32 reason, uint64 validUntil) {
        (result, reason, validUntil,) = ev.evaluate(bytes32(0), rule, _subject(account), _request(), evidence);
    }

    function testInterfaceIdIsTheErcs() public view {
        // IAAFEvaluator: configHash() ^ evaluate(...), as published in assets/erc-8507/vectors/interfaces.json
        bytes4 id = bytes4(keccak256("configHash()"))
            ^ bytes4(keccak256("evaluate(bytes32,bytes32,(bytes32,uint256,address,bytes32),(address,bytes32,bytes32,address,address),bytes)"));
        require(id == 0x5adb69b7, "interface id");
        require(evaluator.supportsInterface(0x5adb69b7), "declares IAAFEvaluator");
        require(evaluator.supportsInterface(0x01ffc9a7), "declares ERC-165");
        require(!evaluator.supportsInterface(0xffffffff), "not everything");
    }

    function testMatchForEveryRuleWhenOwnedActiveAndBound() public view {
        bytes memory ev = abi.encode(agentId);
        (uint8 r1, bytes32 why,) = _eval(evaluator, REGISTERED, cell, ev);
        require(r1 == MATCH && why == "IDENTITY_OWNED", "registered");
        (uint8 r2,,) = _eval(evaluator, ACTIVE, cell, ev);
        require(r2 == MATCH, "active");
        (uint8 r3,,) = _eval(evaluator, BOUND, cell, ev);
        require(r3 == MATCH, "bound");
    }

    function testValidForThisCallOnly() public view {
        (, , uint64 validUntil) = _eval(evaluator, REGISTERED, cell, abi.encode(agentId));
        require(validUntil == 0, "an identity can move at any time");
    }

    function testSomeoneElsesAgentIsNoMatch() public view {
        (uint8 r, bytes32 why,) = _eval(evaluator, REGISTERED, cell, abi.encode(otherAgent));
        require(r == NO_MATCH && why == "IDENTITY_NOT_OWNED", "other's agent");
    }

    function testOperatorKeyHoldsNoIdentity() public view {
        // the cell's evidence presented for the operator's own address: the agent is the account's, not the key's
        (uint8 r,,) = _eval(evaluator, REGISTERED, operator, abi.encode(agentId));
        require(r == NO_MATCH, "operator");
    }

    function testUnknownAgentIsNobodys() public view {
        (uint8 r, bytes32 why,) = _eval(evaluator, REGISTERED, cell, abi.encode(uint256(999)));
        require(r == NO_MATCH && why == "IDENTITY_NOT_OWNED", "unknown agent");
    }

    function testAgentZeroIsAnAgentLikeAnyOther() public {
        // a registry that numbers from 0: the first agent is 0 and its owner matches
        ZeroBasedIdentity zero = new ZeroBasedIdentity();
        FogaIdentityEvaluator ev = new FogaIdentityEvaluator(address(zero), address(aid));
        vm.prank(cell);
        uint256 first = zero.register();
        require(first == 0, "agent 0");
        (uint8 r, bytes32 why,) = _eval(ev, REGISTERED, cell, abi.encode(uint256(0)));
        require(r == MATCH && why == "IDENTITY_OWNED", "agent 0 owned by the cell");
        // and agent 0 is not anybody's for being 0
        (uint8 r2,,) = _eval(ev, REGISTERED, other, abi.encode(uint256(0)));
        require(r2 == NO_MATCH, "agent 0 is the cell's, not another account's");
        // the stub numbers from 1: there agent 0 does not exist and is nobody's
        (uint8 r3,,) = _eval(evaluator, REGISTERED, cell, abi.encode(uint256(0)));
        require(r3 == NO_MATCH, "no agent 0 in the stub");
    }

    function testStaleAnchorIsNoMatchUnderActive() public {
        aid.set(cell, 2, address(identity), agentId); // STALE
        (uint8 r1,,) = _eval(evaluator, REGISTERED, cell, abi.encode(agentId));
        require(r1 == MATCH, "registered ignores the anchor");
        (uint8 r2, bytes32 why,) = _eval(evaluator, ACTIVE, cell, abi.encode(agentId));
        require(r2 == NO_MATCH && why == "ANCHOR_NOT_ACTIVE", "active");
    }

    function testAnchorBoundElsewhereIsNoMatchUnderBound() public {
        aid.set(cell, 1, address(identity), otherAgent);
        (uint8 r,  bytes32 why,) = _eval(evaluator, BOUND, cell, abi.encode(agentId));
        require(r == NO_MATCH && why == "ANCHOR_BOUND_ELSEWHERE", "bound elsewhere");
    }

    function testUndeterminedWhereTheQuestionCannotBeSettled() public {
        bytes memory ev = abi.encode(agentId);
        (uint8 r1, bytes32 w1,) = _eval(evaluator, "bogus", cell, ev);
        require(r1 == UNDETERMINED && w1 == "RULE_UNKNOWN", "rule");
        (uint8 r3, bytes32 w3,) = _eval(evaluator, REGISTERED, cell, abi.encode(agentId, uint256(1)));
        require(r3 == UNDETERMINED && w3 == "EVIDENCE_MALFORMED", "malformed evidence");
        // another kind of subject: an entry reference for the identity itself is not this evaluator's to judge
        FogaIdentityEvaluator.Subject memory entry = FogaIdentityEvaluator.Subject(keccak256("aaf.subject.entry"), block.chainid, address(identity), bytes32(agentId));
        (uint8 r4, bytes32 w4,,) = evaluator.evaluate(bytes32(0), REGISTERED, entry, _request(), ev);
        require(r4 == UNDETERMINED && w4 == "SUBJECT_UNSUPPORTED", "kind");
        // an account on another chain
        FogaIdentityEvaluator.Subject memory elsewhere = FogaIdentityEvaluator.Subject(keccak256("aaf.subject.account"), 1, address(0), bytes32(uint256(uint160(cell))));
        (uint8 r5,,,) = evaluator.evaluate(bytes32(0), REGISTERED, elsewhere, _request(), ev);
        require(r5 == UNDETERMINED, "chain");
        // a registry that does not answer
        FogaIdentityEvaluator broken = new FogaIdentityEvaluator(address(identity), address(new AIDBrokenE()));
        (uint8 r6, bytes32 w6,) = _eval(broken, ACTIVE, cell, ev);
        require(r6 == UNDETERMINED && w6 == "SOURCE_UNAVAILABLE", "aid down");
    }

    function testThePresentedAnchorStandsForEvidence() public {
        // no evidence: the agent the account's anchor is bound to in this registry is the one presented
        (uint8 r1, bytes32 w1,) = _eval(evaluator, BOUND, cell, "");
        require(r1 == MATCH && w1 == "IDENTITY_OWNED", "presented by the anchor");
        // an account with no anchor binding presents no identity: not a member, settled (the ERC's case A, row 3)
        (uint8 r2, bytes32 w2,) = _eval(evaluator, REGISTERED, other, "");
        require(r2 == NO_MATCH && w2 == "IDENTITY_NOT_PRESENTED", "nothing presented");
        // an anchor bound in another registry presents nothing here
        aid.set(other, 1, address(0xBEEF), otherAgent);
        (uint8 r3, bytes32 w3,) = _eval(evaluator, REGISTERED, other, "");
        require(r3 == NO_MATCH && w3 == "IDENTITY_NOT_PRESENTED", "another registry");
        // an anchor bound to an agent the account does not own: the binding names it, the registry says no
        aid.set(operator, 1, address(identity), agentId);
        (uint8 r4, bytes32 w4,) = _eval(evaluator, REGISTERED, operator, "");
        require(r4 == NO_MATCH && w4 == "IDENTITY_NOT_OWNED", "bound but not owned");
        // the anchor registry not answering leaves the question open
        FogaIdentityEvaluator broken = new FogaIdentityEvaluator(address(identity), address(new AIDBrokenE()));
        (uint8 r5, bytes32 w5,) = _eval(broken, REGISTERED, cell, "");
        require(r5 == UNDETERMINED && w5 == "SOURCE_UNAVAILABLE", "aid down");
    }

    function testAgentZeroPresentedByTheAnchor() public {
        ZeroBasedIdentity zero = new ZeroBasedIdentity();
        AIDMockE aid0 = new AIDMockE();
        FogaIdentityEvaluator ev = new FogaIdentityEvaluator(address(zero), address(aid0));
        vm.prank(cell);
        zero.register(); // agent 0
        aid0.set(cell, 1, address(zero), 0);
        (uint8 r, bytes32 why,) = _eval(ev, BOUND, cell, "");
        require(r == MATCH && why == "IDENTITY_OWNED", "agent 0 bound and owned");
    }

    function testConfigHashCommitsToTheRegistries() public {
        FogaIdentityEvaluator again = new FogaIdentityEvaluator(address(identity), address(aid));
        require(again.configHash() == evaluator.configHash(), "same registries, same configuration");
        FogaIdentityEvaluator otherWorld = new FogaIdentityEvaluator(address(identity), address(new AIDMockE()));
        require(otherWorld.configHash() != evaluator.configHash(), "another registry, another configuration");
    }
}
