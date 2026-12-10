// SPDX-License-Identifier: MIT
pragma solidity 0.6.12;

// Emits the events of the StarkEx Perpetual contract that the backend syncs,
// with the same signatures, so a local backend can follow the testnet.
contract Perpetual {
    event LogUserRegistered(address ethKey, uint256 starkKey, address sender);

    event LogStateTransitionFact(bytes32 stateTransitionFact);

    event LogUpdateState(uint256 sequenceNumber, uint256 batchId);

    event LogForcedWithdrawalRequest(
        uint256 starkKey,
        uint256 vaultId,
        uint256 quantizedAmount
    );

    event LogForcedTradeRequest(
        uint256 starkKeyA,
        uint256 starkKeyB,
        uint256 vaultIdA,
        uint256 vaultIdB,
        uint256 collateralAssetId,
        uint256 syntheticAssetId,
        uint256 amountCollateral,
        uint256 amountSynthetic,
        bool aIsBuyingSynthetic,
        uint256 nonce
    );

    event LogWithdrawalAllowed(
        uint256 starkKey,
        uint256 assetType,
        uint256 nonQuantizedAmount,
        uint256 quantizedAmount
    );

    event LogWithdrawalPerformed(
        uint256 starkKey,
        uint256 assetType,
        uint256 nonQuantizedAmount,
        uint256 quantizedAmount,
        address recipient
    );

    event LogFrozen();

    uint256 public sequenceNumber;
    mapping(uint256 => mapping(uint256 => uint256)) public pendingWithdrawals;

    // The dYdX mainnet value. The backend reads it to decide when a forced
    // action the operator ignored makes the exchange freezable.
    function FREEZE_GRACE_PERIOD() external pure returns (uint256) {
        return 14 days;
    }

    function registerUser(address ethKey, uint256 starkKey) external {
        emit LogUserRegistered(ethKey, starkKey, msg.sender);
    }

    function registerEthAddress(
        address ethKey,
        uint256 starkKey,
        bytes calldata
    ) external {
        emit LogUserRegistered(ethKey, starkKey, msg.sender);
    }

    // The real contract emits both events from updateState; the backend pairs
    // every state transition fact with a LogUpdateState.
    function emitLogStateTransitionFact(bytes32 stateTransitionFact) external {
        emit LogStateTransitionFact(stateTransitionFact);
        emit LogUpdateState(sequenceNumber, sequenceNumber);
        sequenceNumber++;
    }

    function forcedWithdrawalRequest(
        uint256 starkKey,
        uint256 vaultId,
        uint256 quantizedAmount,
        bool
    ) external {
        emit LogForcedWithdrawalRequest(starkKey, vaultId, quantizedAmount);
    }

    function forcedTradeRequest(
        uint256 starkKeyA,
        uint256 starkKeyB,
        uint256 vaultIdA,
        uint256 vaultIdB,
        uint256 collateralAssetId,
        uint256 syntheticAssetId,
        uint256 amountCollateral,
        uint256 amountSynthetic,
        bool aIsBuyingSynthetic,
        uint256,
        uint256 nonce,
        bytes calldata,
        bool
    ) external {
        emit LogForcedTradeRequest(
            starkKeyA,
            starkKeyB,
            vaultIdA,
            vaultIdB,
            collateralAssetId,
            syntheticAssetId,
            amountCollateral,
            amountSynthetic,
            aIsBuyingSynthetic,
            nonce
        );
    }

    // Stands in for the real contract applying a forced withdrawal while it
    // processes a state update.
    function allowWithdrawal(
        uint256 starkKey,
        uint256 assetType,
        uint256 quantizedAmount
    ) external {
        pendingWithdrawals[starkKey][assetType] += quantizedAmount;
        emit LogWithdrawalAllowed(
            starkKey,
            assetType,
            quantizedAmount,
            quantizedAmount
        );
    }

    function withdraw(uint256 starkKey, uint256 assetType) external {
        uint256 amount = pendingWithdrawals[starkKey][assetType];
        pendingWithdrawals[starkKey][assetType] = 0;
        emit LogWithdrawalPerformed(
            starkKey,
            assetType,
            amount,
            amount,
            msg.sender
        );
    }

    // The three overloads the frontend may send (packages/shared/src/FreezeRequest.ts).
    function freezeRequest(
        uint256,
        uint256,
        uint256
    ) external {
        emit LogFrozen();
    }

    function freezeRequest(uint256, uint256) external {
        emit LogFrozen();
    }

    function freezeRequest(
        uint256,
        uint256,
        uint256,
        uint256,
        uint256,
        uint256,
        uint256,
        uint256,
        bool,
        uint256
    ) external {
        emit LogFrozen();
    }
}
