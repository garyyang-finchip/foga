// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// @title  FogaTestAsset — a LOCAL-CHAIN ERC-20 the genesis pays agents in
/// @notice A plain ERC-20 with the decimals given at construction (the genesis uses 6), minted by its deployer only, for
///         the ERC-8458 act of a local world: agents are paid with ordinary `transfer` and `transferFrom` calls, whose
///         `Transfer` logs are what an income statement counts. It is worth nothing, is never deployed into a public
///         world, and no FOGA reader counts it unless told to (docs/income.md).
contract FogaTestAsset {
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    string public name;
    string public symbol;
    uint8 public immutable decimals;
    address public immutable minter;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) {
        name = name_;
        symbol = symbol_;
        decimals = decimals_;
        minter = msg.sender;
    }

    /// @notice A mint is a `Transfer` from the zero address: never a payment of an income statement.
    function mint(address to, uint256 value) external {
        require(msg.sender == minter, "FogaTestAsset: not the minter");
        require(to != address(0), "FogaTestAsset: mint to zero");
        totalSupply += value;
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= value, "FogaTestAsset: allowance");
            allowance[from][msg.sender] = allowed - value;
        }
        _transfer(from, to, value);
        return true;
    }

    function _transfer(address from, address to, uint256 value) private {
        require(to != address(0), "FogaTestAsset: transfer to zero");
        require(balanceOf[from] >= value, "FogaTestAsset: balance");
        unchecked {
            balanceOf[from] -= value;
        }
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }
}
