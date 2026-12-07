// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @dev The ERC-8447 swarm registry reads this policy makes: a member's status and role.
interface ISwarmMembershipLike {
    enum MemberStatus { NONE, CANDIDATE, ACTIVE, SUSPENDED, EXITED }

    struct Member {
        bytes32 roleId;
        MemberStatus status;
        uint8 suspension;
        uint8 exitReason;
        bool admitted;
        bool accepted;
        bool substituted;
        uint32 admittedPhase;
        uint32 carriedPhase;
        uint64 admittedAt;
        uint64 suspendedAt;
        uint64 exitedAt;
        uint64 lastActivity;
        bytes32 acceptedCharter;
        uint32 acceptedVersion;
        uint32 acceptedCommitment;
    }

    function getMember(bytes32 swarmId, address account) external view returns (Member memory);
}

/// @title  FogaSwarmAdmission — an ERC-8414 admission policy for the work of a swarm
/// @notice The submission policy (`ITaskAdmission`) a publisher fixes at mint for a task a swarm recruited for
///         (ERC-8536) is to deliver: the task contract asks it, by STATICCALL under a fixed gas limit, before it
///         reserves anything for a submission. It admits the submitter it was deployed for — the swarm's account,
///         which submits the work the members chose — and, when it names a swarm registry, the ACTIVE members of one
///         role of one swarm (a seated member submitting directly). Anything else is refused. Every parameter is
///         fixed at deployment, and the policy answers for one task contract and, when given, one task version:
///         work delivered against a later version is not admitted by a policy written for an earlier one.
contract FogaSwarmAdmission {
    /// @dev type(ITaskAdmission).interfaceId: admit(address,uint256,address,bytes32,uint64).
    bytes4 public constant TASK_ADMISSION_INTERFACE_ID = 0x1262f0b4;

    address public immutable taskContract;
    /// @notice The task version admitted submissions must cite; 0 admits every version.
    uint64 public immutable taskVersion;
    /// @notice The one submitter admitted as such; zero for none.
    address public immutable submitter;
    /// @notice The swarm registry whose members are admitted; zero for none.
    ISwarmMembershipLike public immutable swarms;
    bytes32 public immutable swarmId;
    /// @notice The role a member must hold; zero for any role.
    bytes32 public immutable roleId;

    constructor(address taskContract_, uint64 taskVersion_, address submitter_, ISwarmMembershipLike swarms_, bytes32 swarmId_, bytes32 roleId_) {
        require(taskContract_ != address(0), "FogaSwarmAdmission: zero task contract");
        require(submitter_ != address(0) || address(swarms_) != address(0), "FogaSwarmAdmission: admits nobody");
        taskContract = taskContract_;
        taskVersion = taskVersion_;
        submitter = submitter_;
        swarms = swarms_;
        swarmId = swarmId_;
        roleId = roleId_;
    }

    /// @notice ITaskAdmission: whether `who` may submit against `tokenId` at `version` of `task`.
    function admit(address task, uint256, address who, bytes32, uint64 version) external view returns (bool) {
        if (task != taskContract) return false;
        if (taskVersion != 0 && version != taskVersion) return false;
        if (who == submitter && who != address(0)) return true;
        if (address(swarms) == address(0)) return false;
        try swarms.getMember(swarmId, who) returns (ISwarmMembershipLike.Member memory m) {
            return m.status == ISwarmMembershipLike.MemberStatus.ACTIVE && (roleId == bytes32(0) || m.roleId == roleId);
        } catch {
            return false;
        }
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 || interfaceId == TASK_ADMISSION_INTERFACE_ID;
    }
}
