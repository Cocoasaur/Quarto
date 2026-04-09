(function () {
    function normalizeText(value) {
        return String(value || '').trim();
    }

    function getRoomValue(value) {
        if (value && typeof value === 'object') {
            return normalizeText(
                value.room
                ?? value.roomNumber
                ?? value.roomNo
                ?? value.number
            );
        }

        return normalizeText(value);
    }

    function toMoney(value, fallback = null) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        if (Number.isFinite(parsed) && parsed >= 0) {
            return Number(parsed.toFixed(2));
        }

        const fallbackParsed = Number(String(fallback ?? '').replace(/,/g, '').trim());
        if (Number.isFinite(fallbackParsed) && fallbackParsed >= 0) {
            return Number(fallbackParsed.toFixed(2));
        }

        return null;
    }

    function getRentValue(value, fallback = null) {
        if (value && typeof value === 'object') {
            return toMoney(
                value.rent
                ?? value.monthlyRent
                ?? value.amountDue,
                fallback
            );
        }

        return toMoney(value, fallback);
    }

    function toMillis(value) {
        if (!value) return 0;

        if (typeof value === 'number' && Number.isFinite(value)) {
            return value > 0 ? value : 0;
        }

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const date = value.toDate();
            return Number.isNaN(date.getTime()) ? 0 : date.getTime();
        }

        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const millis = (value.seconds * 1000) + Math.floor(Number(value.nanoseconds || 0) / 1000000);
            return Number.isFinite(millis) && millis > 0 ? millis : 0;
        }

        const raw = normalizeText(value);
        if (!raw) return 0;

        const parsed = new Date(raw);
        return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
    }

    function normalizePaymentType(value) {
        const normalized = normalizeText(value)
            .toLowerCase()
            .replace(/[_-]+/g, ' ')
            .replace(/\s+/g, ' ');

        if (normalized === 'downpayment' || normalized === 'down payment') return 'deposit';
        return normalized;
    }

    function isMonthlyRentPaymentType(value) {
        return normalizePaymentType(value) === 'monthly rent';
    }

    function isDepositPaymentType(value) {
        return normalizePaymentType(value) === 'deposit';
    }

    function toReceiptTypeLabel(value) {
        if (isMonthlyRentPaymentType(value)) return 'Monthly Rent';
        if (isDepositPaymentType(value)) return 'Deposit';

        const normalized = normalizePaymentType(value);
        if (!normalized) return '';

        return normalized.replace(/\b\w/g, (char) => char.toUpperCase());
    }

    function normalizeEligibleReceiptTypes(value) {
        const rawList = Array.isArray(value)
            ? value
            : (value ? [value] : ['Monthly Rent']);

        const unique = [];

        rawList.forEach((entry) => {
            const label = toReceiptTypeLabel(entry);
            if (!label || unique.includes(label)) return;
            unique.push(label);
        });

        return unique.length ? unique : ['Monthly Rent'];
    }

    function normalizeMoveContext(raw) {
        if (!raw || typeof raw !== 'object') return null;

        const fromRoom = getRoomValue(raw.fromRoom);
        const toRoom = getRoomValue(raw.toRoom);
        const movedAt = raw.movedAt || raw.createdAt || raw.updatedAt || null;
        const movedAtMs = toMillis(movedAt);
        const fromRent = getRentValue(raw.fromRent);
        const toRent = getRentValue(raw.toRent);
        const explicitEligibleTypes = Array.isArray(raw.eligibleReceiptTypes) && raw.eligibleReceiptTypes.length
            ? raw.eligibleReceiptTypes
            : (raw.appliesTo ? [raw.appliesTo] : []);
        const inferredEligibleTypes = (
            fromRent != null
            && toRent != null
            && toRent > fromRent + 0.0001
        )
            ? ['Monthly Rent', 'Deposit']
            : ['Monthly Rent'];
        const eligibleReceiptTypes = normalizeEligibleReceiptTypes(
            explicitEligibleTypes.length ? explicitEligibleTypes : inferredEligibleTypes
        );

        if (!fromRoom || !toRoom || fromRoom === toRoom) return null;

        return {
            fromRoom,
            toRoom,
            fromRent,
            toRent,
            movedAt,
            movedAtMs,
            eligibleReceiptTypes,
            appliesTo: eligibleReceiptTypes[0] || 'Monthly Rent',
            source: normalizeText(raw.source),
            sourceId: normalizeText(raw.sourceId || raw.id),
        };
    }

    function normalizeTransition(raw) {
        return normalizeMoveContext(raw);
    }

    function buildRoomReceiptTransition({
        fromRoom,
        toRoom,
        fromRent,
        toRent,
        movedAt,
        eligibleReceiptTypes,
        appliesTo = 'Monthly Rent',
    } = {}) {
        const normalizedFromRoom = normalizeText(fromRoom);
        const normalizedToRoom = normalizeText(toRoom);
        const normalizedEligibleTypes = normalizeEligibleReceiptTypes(
            Array.isArray(eligibleReceiptTypes) && eligibleReceiptTypes.length
                ? eligibleReceiptTypes
                : [appliesTo]
        );

        if (!normalizedFromRoom || !normalizedToRoom || normalizedFromRoom === normalizedToRoom) {
            return null;
        }

        return {
            fromRoom: normalizedFromRoom,
            toRoom: normalizedToRoom,
            fromRent: toMoney(fromRent),
            toRent: toMoney(toRent),
            movedAt: movedAt || new Date().toISOString(),
            eligibleReceiptTypes: normalizedEligibleTypes,
            appliesTo: normalizedEligibleTypes[0] || 'Monthly Rent',
        };
    }

    function normalizeAuditMoveContext(raw) {
        if (!raw || typeof raw !== 'object') return null;

        const before = raw.before && typeof raw.before === 'object' ? raw.before : {};
        const after = raw.after && typeof raw.after === 'object' ? raw.after : {};

        return normalizeMoveContext({
            fromRoom: getRoomValue(before),
            toRoom: getRoomValue(after),
            fromRent: getRentValue(before),
            toRent: getRentValue(after),
            movedAt: raw.createdAt || raw.movedAt || raw.updatedAt || null,
            eligibleReceiptTypes: raw.eligibleReceiptTypes,
            appliesTo: raw.appliesTo,
            source: 'audit',
            sourceId: raw.id,
        });
    }

    function buildRoomReassignmentNote(fromRoom) {
        const normalizedFromRoom = normalizeText(fromRoom);
        if (!normalizedFromRoom) return '';
        return `First payment after reassignment from Room ${normalizedFromRoom}.`;
    }

    function matchesEligibleTransitionType(type, transition) {
        const normalizedTransition = normalizeTransition(transition);
        if (!normalizedTransition) return false;

        const normalizedType = normalizePaymentType(type);
        if (!normalizedType) return false;

        return normalizedTransition.eligibleReceiptTypes
            .some((entry) => normalizePaymentType(entry) === normalizedType);
    }

    function shouldConsumeTransition({ paymentType, chargeTypes, transition } = {}) {
        const normalizedTransition = normalizeTransition(transition);
        if (!normalizedTransition) return false;

        if (matchesEligibleTransitionType(paymentType, normalizedTransition)) return true;

        return (Array.isArray(chargeTypes) ? chargeTypes : [])
            .some((type) => matchesEligibleTransitionType(type, normalizedTransition));
    }

    function buildPaymentRoomSnapshot({ paymentType, chargeTypes, liveRoom, transition } = {}) {
        const normalizedTransition = normalizeTransition(transition);
        const resolvedRoom = normalizeText(liveRoom) || normalizeText(normalizedTransition?.toRoom);

        if (!shouldConsumeTransition({ paymentType, chargeTypes, transition: normalizedTransition })) {
            return {
                room: resolvedRoom,
                roomReassignmentFrom: '',
                roomReassignmentNote: '',
                consumeTransition: false,
            };
        }

        const fromRoom = normalizeText(normalizedTransition?.fromRoom);
        const note = buildRoomReassignmentNote(fromRoom);

        return {
            room: resolvedRoom || normalizeText(normalizedTransition?.toRoom),
            roomReassignmentFrom: fromRoom,
            roomReassignmentNote: note,
            consumeTransition: Boolean((resolvedRoom || normalizedTransition?.toRoom) && fromRoom && note),
        };
    }

    function normalizePaymentRecord(raw) {
        if (!raw || typeof raw !== 'object') return null;

        return {
            id: normalizeText(raw.id),
            tenantUid: normalizeText(raw.tenantUid),
            type: toReceiptTypeLabel(raw.type || raw.paymentType || raw.chargeType),
            room: getRoomValue(raw.room || raw),
            roomReassignmentFrom: normalizeText(raw.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(raw.roomReassignmentNote),
            createdAt: raw.createdAt || null,
            updatedAt: raw.updatedAt || null,
            paidOn: raw.paidOn || null,
            dueDate: raw.dueDate || null,
        };
    }

    function getPaymentTimelineMs(payment) {
        const normalizedPayment = normalizePaymentRecord(payment);
        if (!normalizedPayment) return 0;

        return (
            toMillis(normalizedPayment.createdAt)
            || toMillis(normalizedPayment.updatedAt)
            || toMillis(normalizedPayment.paidOn)
            || toMillis(normalizedPayment.dueDate)
        );
    }

    function comparePaymentsForMove(a, b) {
        const left = normalizePaymentRecord(a);
        const right = normalizePaymentRecord(b);
        const byTimeline = getPaymentTimelineMs(left) - getPaymentTimelineMs(right);
        if (byTimeline !== 0) return byTimeline;

        const byDueDate = toMillis(left?.dueDate) - toMillis(right?.dueDate);
        if (byDueDate !== 0) return byDueDate;

        return normalizeText(left?.id).localeCompare(normalizeText(right?.id));
    }

    function dedupeMoveContexts(moves) {
        const unique = new Map();

        (Array.isArray(moves) ? moves : []).forEach((entry) => {
            const normalizedMove = normalizeMoveContext(entry);
            if (!normalizedMove) return;

            const key = [
                normalizedMove.fromRoom,
                normalizedMove.toRoom,
                normalizedMove.movedAtMs || normalizeText(normalizedMove.movedAt),
                normalizedMove.eligibleReceiptTypes.join('|'),
            ].join('::');

            if (!unique.has(key)) {
                unique.set(key, normalizedMove);
            }
        });

        return [...unique.values()].sort((left, right) => {
            const leftMs = Number(left?.movedAtMs || 0);
            const rightMs = Number(right?.movedAtMs || 0);
            if (leftMs !== rightMs) return leftMs - rightMs;
            return normalizeText(left?.fromRoom).localeCompare(normalizeText(right?.fromRoom));
        });
    }

    function isPaymentEligibleForMove(payment, moveContext) {
        const normalizedPayment = normalizePaymentRecord(payment);
        const normalizedMove = normalizeMoveContext(moveContext);
        if (!normalizedPayment || !normalizedMove) return false;
        return matchesEligibleTransitionType(normalizedPayment.type, normalizedMove);
    }

    function findFirstEligiblePaymentForMove({ payments, moveContext, nextMoveContext = null, tenantUid = '' } = {}) {
        const normalizedMove = normalizeMoveContext(moveContext);
        if (!normalizedMove) return null;

        const nextMove = normalizeMoveContext(nextMoveContext);
        const nextMoveMs = Number(nextMove?.movedAtMs || 0);
        const moveMs = Number(normalizedMove.movedAtMs || 0);
        const normalizedTenantUid = normalizeText(tenantUid);

        const candidates = (Array.isArray(payments) ? payments : [])
            .map((entry) => normalizePaymentRecord(entry))
            .filter(Boolean)
            .filter((entry) => {
                if (normalizedTenantUid && normalizeText(entry.tenantUid) && normalizeText(entry.tenantUid) !== normalizedTenantUid) {
                    return false;
                }

                if (!isPaymentEligibleForMove(entry, normalizedMove)) {
                    return false;
                }

                const paymentMs = getPaymentTimelineMs(entry);
                if (moveMs > 0 && paymentMs > 0 && paymentMs < moveMs) {
                    return false;
                }

                if (moveMs > 0 && nextMoveMs > 0 && paymentMs >= nextMoveMs) {
                    return false;
                }

                return true;
            })
            .sort(comparePaymentsForMove);

        return candidates[0] || null;
    }

    function resolvePaymentRoomReceipt({ payment, payments, transition = null, moveContexts = [] } = {}) {
        const normalizedPayment = normalizePaymentRecord(payment);
        if (!normalizedPayment) {
            return {
                room: '',
                roomReassignmentFrom: '',
                roomReassignmentNote: '',
                matchedMove: null,
                needsRepair: false,
                source: 'none',
            };
        }

        if (normalizedPayment.roomReassignmentNote) {
            return {
                room: normalizedPayment.room,
                roomReassignmentFrom: normalizedPayment.roomReassignmentFrom,
                roomReassignmentNote: normalizedPayment.roomReassignmentNote,
                matchedMove: null,
                needsRepair: false,
                source: 'saved',
            };
        }

        const normalizedMoves = dedupeMoveContexts([
            transition,
            ...(Array.isArray(moveContexts) ? moveContexts : []),
        ]);

        for (let index = 0; index < normalizedMoves.length; index += 1) {
            const move = normalizedMoves[index];
            const nextMove = normalizedMoves[index + 1] || null;
            const firstEligiblePayment = findFirstEligiblePaymentForMove({
                payments,
                moveContext: move,
                nextMoveContext: nextMove,
                tenantUid: normalizedPayment.tenantUid,
            });

            if (!firstEligiblePayment || normalizeText(firstEligiblePayment.id) !== normalizeText(normalizedPayment.id)) {
                continue;
            }

            return {
                room: normalizedPayment.room || move.toRoom,
                roomReassignmentFrom: normalizedPayment.roomReassignmentFrom || move.fromRoom,
                roomReassignmentNote: buildRoomReassignmentNote(move.fromRoom),
                matchedMove: move,
                needsRepair: true,
                source: 'inferred',
            };
        }

        return {
            room: normalizedPayment.room,
            roomReassignmentFrom: normalizedPayment.roomReassignmentFrom,
            roomReassignmentNote: '',
            matchedMove: null,
            needsRepair: false,
            source: 'none',
        };
    }

    window.QuartoRoomReceiptTransition = {
        normalizeText,
        getRoomValue,
        toMoney,
        getRentValue,
        toMillis,
        normalizePaymentType,
        isMonthlyRentPaymentType,
        isDepositPaymentType,
        toReceiptTypeLabel,
        normalizeEligibleReceiptTypes,
        normalizeMoveContext,
        normalizeTransition,
        buildRoomReceiptTransition,
        normalizeAuditMoveContext,
        buildRoomReassignmentNote,
        matchesEligibleTransitionType,
        shouldConsumeTransition,
        buildPaymentRoomSnapshot,
        normalizePaymentRecord,
        getPaymentTimelineMs,
        comparePaymentsForMove,
        dedupeMoveContexts,
        isPaymentEligibleForMove,
        findFirstEligiblePaymentForMove,
        resolvePaymentRoomReceipt,
    };
})();
