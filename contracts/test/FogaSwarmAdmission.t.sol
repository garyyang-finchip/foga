// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {FogaSwarmAdmission, ISwarmMembershipLike} from "../src/FogaSwarmAdmission.sol";

contract SwarmsStub is ISwarmMembershipLike {
    mapping(bytes32 => mapping(address => Member)) internal members;
    bool public broken;

    function set(bytes32 swarmId, address account, bytes32 roleId, MemberStatus status) external {
        Member storage m = members[swarmId][account];
        m.roleId = roleId;
        m.status = status;
    }

    function breakIt() external {
        broken = true;
    }

    function getMember(bytes32 swarmId, address account) external view returns (Member memory) {
        require(!broken, "broken");
        return members[swarmId][account];
    }
}

contract FogaSwarmAdmissionTest {
    address constant TASKS = address(0x8414);
    address constant SWARM_ACCOUNT = address(0x5A);
    address constant A = address(0xA);
    address constant C = address(0xC);
    address constant STRANGER = address(0xE);
    bytes32 constant SWARM = keccak256("swarm");
    bytes32 constant AUTHOR = keccak256("author");
    bytes32 constant COORDINATOR = keccak256("coordinator");

    SwarmsStub swarms;

    function setUp() public {
        swarms = new SwarmsStub();
        swarms.set(SWARM, A, AUTHOR, ISwarmMembershipLike.MemberStatus.ACTIVE);
        swarms.set(SWARM, C, AUTHOR, ISwarmMembershipLike.MemberStatus.SUSPENDED);
        swarms.set(SWARM, address(0xB), COORDINATOR, ISwarmMembershipLike.MemberStatus.ACTIVE);
    }

    function test_interface() public {
        FogaSwarmAdmission p = new FogaSwarmAdmission(TASKS, 0, SWARM_ACCOUNT, ISwarmMembershipLike(address(0)), bytes32(0), bytes32(0));
        require(p.supportsInterface(0x01ffc9a7), "expected true");
        require(p.supportsInterface(0x1262f0b4), "expected true");
        require(!(p.supportsInterface(0xffffffff)), "expected false");
        require(p.TASK_ADMISSION_INTERFACE_ID() == bytes4(keccak256("admit(address,uint256,address,bytes32,uint64)")), "interface id");
    }

    function test_theSubmitterOnly() public {
        FogaSwarmAdmission p = new FogaSwarmAdmission(TASKS, 0, SWARM_ACCOUNT, ISwarmMembershipLike(address(0)), bytes32(0), bytes32(0));
        require(p.admit(TASKS, 1, SWARM_ACCOUNT, bytes32(0), 1), "expected true");
        require(p.admit(TASKS, 7, SWARM_ACCOUNT, bytes32(0), 3), "any token, any version when no version is fixed");
        require(!(p.admit(TASKS, 1, A, bytes32(0), 1)), "a member is not the submitter");
        require(!(p.admit(address(0x9999), 1, SWARM_ACCOUNT, bytes32(0), 1)), "another task contract");
        require(!(p.admit(TASKS, 1, address(0), bytes32(0), 1)), "expected false");
    }

    function test_activeMembersOfTheRole() public {
        FogaSwarmAdmission p = new FogaSwarmAdmission(TASKS, 0, address(0), ISwarmMembershipLike(address(swarms)), SWARM, AUTHOR);
        require(p.admit(TASKS, 1, A, bytes32(0), 1), "an ACTIVE author");
        require(!(p.admit(TASKS, 1, C, bytes32(0), 1)), "a SUSPENDED author");
        require(!(p.admit(TASKS, 1, address(0xB), bytes32(0), 1)), "an ACTIVE member of another role");
        require(!(p.admit(TASKS, 1, STRANGER, bytes32(0), 1)), "not a member");
        FogaSwarmAdmission anyRole = new FogaSwarmAdmission(TASKS, 0, address(0), ISwarmMembershipLike(address(swarms)), SWARM, bytes32(0));
        require(anyRole.admit(TASKS, 1, address(0xB), bytes32(0), 1), "any role when none is named");
    }

    function test_theVersion() public {
        FogaSwarmAdmission p = new FogaSwarmAdmission(TASKS, 2, SWARM_ACCOUNT, ISwarmMembershipLike(address(swarms)), SWARM, AUTHOR);
        require(p.admit(TASKS, 1, SWARM_ACCOUNT, bytes32(0), 2), "expected true");
        require(p.admit(TASKS, 1, A, bytes32(0), 2), "expected true");
        require(!(p.admit(TASKS, 1, SWARM_ACCOUNT, bytes32(0), 3)), "a later version is not admitted");
        require(!(p.admit(TASKS, 1, A, bytes32(0), 1)), "expected false");
    }

    function test_aRegistryThatDoesNotAnswerRefuses() public {
        FogaSwarmAdmission p = new FogaSwarmAdmission(TASKS, 0, SWARM_ACCOUNT, ISwarmMembershipLike(address(swarms)), SWARM, AUTHOR);
        swarms.breakIt();
        require(!(p.admit(TASKS, 1, A, bytes32(0), 1)), "expected false");
        require(p.admit(TASKS, 1, SWARM_ACCOUNT, bytes32(0), 1), "the submitter does not depend on the registry");
    }

    function test_admitsSomebody() public {
        try new FogaSwarmAdmission(TASKS, 0, address(0), ISwarmMembershipLike(address(0)), bytes32(0), bytes32(0)) returns (FogaSwarmAdmission) {
            revert("a policy that admits nobody was deployed");
        } catch Error(string memory reason) {
            require(keccak256(bytes(reason)) == keccak256("FogaSwarmAdmission: admits nobody"), reason);
        }
        try new FogaSwarmAdmission(address(0), 0, SWARM_ACCOUNT, ISwarmMembershipLike(address(0)), bytes32(0), bytes32(0)) returns (FogaSwarmAdmission) {
            revert("a policy without a task contract was deployed");
        } catch Error(string memory reason) {
            require(keccak256(bytes(reason)) == keccak256("FogaSwarmAdmission: zero task contract"), reason);
        }
    }
}
