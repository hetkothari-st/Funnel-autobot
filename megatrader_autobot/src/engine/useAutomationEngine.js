import { useEffect, useRef } from 'react';
import { megaTraderAPI } from '../utils/megaTraderAPI';

/**
 * useAutomationEngine - Runs the automated order execution loop.
 */
export const useAutomationEngine = ({
    isAutomationEnabled,
    depthData,
    monitoredTokens,
    positions,
    autoOrderThreshold,
    autoOrderSlicePercentage,
    orderSide,
    allowNonZeroDecimals,
    onLogEvent,
    status
}) => {
    const latestDepthData = useRef(depthData);
    const priceLevels = useRef({});
    const lastProcessedTimes = useRef({});
    const engineStartTime = useRef(0);
    // Tracks in-flight SELL qty per posKey, not yet reflected in React positions state,
    // so back-to-back sell triggers cannot sell more than the confirmed long position.
    const pendingSellQty = useRef({});

    // Settings refs
    const settingsRef = useRef({});
    settingsRef.current = {
        autoOrderThreshold,
        autoOrderSlicePercentage,
        orderSide,
        allowNonZeroDecimals,
        positions
    };

    const onLogEventRef = useRef(onLogEvent);
    onLogEventRef.current = onLogEvent;

    const statusRef = useRef(status);
    statusRef.current = status;

    useEffect(() => {
        latestDepthData.current = depthData;
    }, [depthData]);

    // Reset pending-sell tracker whenever React positions state updates.
    // Once positions reflects a confirmed fill, the in-flight delta has landed.
    useEffect(() => {
        pendingSellQty.current = {};
    }, [positions]);

    useEffect(() => {
        if (isAutomationEnabled) {
            engineStartTime.current = Date.now();
        }
    }, [isAutomationEnabled]);

    useEffect(() => {
        if (monitoredTokens.length === 0 && (!positions || Object.keys(positions).length === 0)) return;

        const pollInterval = setInterval(() => {
            if (!isAutomationEnabled) return;

            const st = statusRef.current;
            if (st?.toLowerCase() !== 'connected') return;

            const WARMUP_MS = 2000;
            if (Date.now() - engineStartTime.current < WARMUP_MS) return;

            const {
                autoOrderThreshold,
                autoOrderSlicePercentage,
                orderSide: currentOrderSide,
                allowNonZeroDecimals: currentAllowNonZeroDecimals,
            } = settingsRef.current;

            const currentData = latestDepthData.current;

            // ---- Automated Entry Logic (Monitored Tokens) ----
            monitoredTokens.forEach(item => {
                if (!item.tkn) return; // Ignore dummy base-settings tokens
                const tkn = item.tkn;
                const depth = currentData[tkn] || currentData[Number(tkn)];
                if (!depth) return;

                const lastTime = lastProcessedTimes.current[item.id] || 0;
                const pktTime = depth._receivedAt || 0;
                if (pktTime <= lastTime) return;
                lastProcessedTimes.current[item.id] = pktTime;

                // One direction for all contracts, chosen with the Buy/Sell switch in Order Config.
                // Buy fires on a large buyer queue (bids), Sell on a large seller queue (asks).
                const sides = [currentOrderSide === 'sell' ? 'sell' : 'buy'];

                sides.forEach(side => {
                    const internalSide = side === 'buy' ? 'bid' : 'ask';
                    const depths = depth.depths || [];
                    const qualifyingDepths = depths.filter(d => (internalSide === 'bid' ? d.BQ : d.SQ) > 0);

                    qualifyingDepths.forEach(matchingDepth => {
                        (async () => {
                            try {
                                const observedQty = Number(internalSide === 'bid' ? matchingDepth.BQ : matchingDepth.SQ);
                                const price = internalSide === 'bid' ? matchingDepth.BP : matchingDepth.SP;
                                const priceVal = parseFloat(price);
                                const now = Date.now();

                                // Strict .00 mode: skip prices with non-zero decimal part
                                if (!currentAllowNonZeroDecimals && Math.round(priceVal * 100) % 100 !== 0) return;

                                const autoLevelKey = `${item.id}_${side}_auto`;
                                if (!priceLevels.current[autoLevelKey]) {
                                    priceLevels.current[autoLevelKey] = { lastOrderTime: 0 };
                                }
                                const autoState = priceLevels.current[autoLevelKey];
                                const autoTimeDiff = Date.now() - autoState.lastOrderTime;

                                if (autoTimeDiff <= 5000) return;

                                // 40s per-price cooldown — prevent duplicate orders at same price level
                                const priceCooldownKey = `${item.id}_${side}_p${priceVal}`;
                                if (Date.now() - (priceLevels.current[priceCooldownKey] || 0) < 40000) return;

                                // CORE TRIGGER CONDITION: Meets single threshold
                                const tokenThreshold = item.autoOrderThreshold || autoOrderThreshold;

                                if (observedQty >= tokenThreshold) {
                                    let lotBase = 65; // Default Nifty
                                    if (item.index === 'SENSEX' || item.index === 'BSX') lotBase = 20;
                                    if (item.index === 'BANKNIFTY') lotBase = 15;
                                    if (item.index === 'FINNIFTY') lotBase = 40;

                                    // Compute execution qty up front — needed for the short-sell guard below.
                                    let actualExecutionQty;
                                    if (item.autoOrderExecutionQty) {
                                        actualExecutionQty = Number(item.autoOrderExecutionQty);
                                    } else {
                                        // autoOrderSlicePercentage is now a direct lot size value
                                        actualExecutionQty = Number(item.slicePercentage || autoOrderSlicePercentage || 65);
                                    }

                                    // --- POSITION CHECKS ---
                                    const ePosKey = (item.monitorId !== null && item.monitorId !== undefined)
                                        ? `${item.tkn}_${item.monitorId}` : item.tkn;
                                    const existingPos = (settingsRef.current.positions || {})[ePosKey];
                                    const reactQty = existingPos?.qty || 0;

                                    // SHORT-SELL GUARD: no shorting. Sell only what is CONFIRMED long,
                                    // minus sells already in flight. In-flight BUYs do not count.
                                    if (side === 'sell') {
                                        const pending = pendingSellQty.current[ePosKey] || 0;
                                        const availableToSell = Math.max(0, reactQty) - pending;
                                        if (availableToSell < actualExecutionQty) {
                                            console.log(`[Autobot] SELL BLOCKED: availableToSell=${availableToSell} < ${actualExecutionQty} | reactQty=${reactQty} pending=${pending} for ${item.index} ${item.strike} ${item.type}`);
                                            return;
                                        }
                                    }

                                    // NO-LOSS CLAUSE: don't add to a losing position
                                    if (existingPos && existingPos.qty !== 0 && existingPos.avgPrice > 0) {
                                        const addingToLoss =
                                            (side === 'buy'  && existingPos.qty > 0 && priceVal > existingPos.avgPrice) ||
                                            (side === 'sell' && existingPos.qty < 0 && priceVal < existingPos.avgPrice);
                                        if (addingToLoss) {
                                            console.log(`[Autobot] NO-LOSS CLAUSE: Skipping ${side.toUpperCase()} entry for ${item.index} ${item.strike} ${item.type} | Price:${priceVal} vs Avg:${existingPos.avgPrice.toFixed(2)}`);
                                            return;
                                        }
                                    }

                                    // Step ahead of the queue: buy 10 paise above it, sell 10 paise below.
                                    // A queue of 1 lakh+ gets 20 paise.
                                    const crossHardLimit = observedQty >= 100000;
                                    const step = crossHardLimit ? 0.20 : 0.10;
                                    const executionPrice = parseFloat((side === 'buy' ? priceVal + step : priceVal - step).toFixed(2));

                                    autoState.lastOrderTime = Date.now();
                                    priceLevels.current[priceCooldownKey] = Date.now();
                                    // Register pending sell BEFORE await so a concurrent sell sees it and backs off.
                                    if (side === 'sell') {
                                        pendingSellQty.current[ePosKey] = (pendingSellQty.current[ePosKey] || 0) + actualExecutionQty;
                                    }
                                    console.log(`[Autobot] Firing | Observed:${observedQty} >= Threshold:${tokenThreshold} | Qty:${actualExecutionQty} Price:${executionPrice}`);

                                    const details = {
                                        index: item.index, strike: item.strike, type: item.type,
                                        side, observedQty, price: executionPrice,
                                        time: new Date().toLocaleTimeString(),
                                        timestamp: now, tokenId: item.id, tkn: item.tkn,
                                        executionQty: actualExecutionQty,
                                        triggerPrice: 0,
                                        monitorId: item.monitorId
                                    };

                                    const result = await megaTraderAPI.triggerOrder(details);
                                    if (onLogEventRef.current) {
                                        const finalStatus = result && result.Error === null
                                            ? (crossHardLimit ? '1 LAC EXEC' : 'INSTANT EXEC')
                                            : 'FAILED';
                                        const errorMsg = result && result.Error ? ` | Error: ${result.Error}` : '';
                                        onLogEventRef.current(
                                            `Order ${finalStatus === 'FAILED' ? 'FAILED' : 'Executed'} for ${item.index} ${item.strike} ${item.type} | Qty: ${actualExecutionQty}@${executionPrice}${errorMsg}`,
                                            finalStatus === 'FAILED' ? 'error' : 'success',
                                            {
                                                token: `${item.index} ${item.strike} ${item.type}`,
                                                side: side.toUpperCase(),
                                                qty: actualExecutionQty,
                                                price: executionPrice,
                                                status: finalStatus,
                                                intOrdNo: result?.IntOrdNo || null,
                                                tkn: item.tkn,
                                                tokenId: item.id,
                                                monitorId: item.monitorId
                                            }
                                        );
                                    }
                                }
                            } catch (err) {
                                console.error('[Autobot] Unhandled error in depth processing:', err);
                            }
                        })();
                    });
                });
            });
        }, 100);

        return () => {
            clearInterval(pollInterval);
            priceLevels.current = {};
        };
    }, [monitoredTokens, isAutomationEnabled]); // NOTE: positions intentionally excluded — engine reads via settingsRef.current so cooldowns survive position updates

    return {};
};
