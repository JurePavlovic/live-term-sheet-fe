import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4';

const STORAGE_KEY = 'term-sheet-collab-prototype-v4';
const runtimeEnv = globalThis?.window?.['__TERM_SHEET_PROTO_ENV__'] || {};

const defaults = {
    appBaseUrl: runtimeEnv.APP_BASE_URL || 'http://127.0.0.1:8000/level-app',
    supabaseUrl: runtimeEnv.SUPABASE_URL || 'http://127.0.0.1:54321',
    supabaseAnonKey: runtimeEnv.SUPABASE_ANON_KEY ||
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0',
    caseId: runtimeEnv.CASE_ID || '',
    termSheetId: runtimeEnv.TERM_SHEET_ID || '',
    tokenA: runtimeEnv.TOKEN_A || runtimeEnv.AUTH_TOKEN || '',
    tokenB: runtimeEnv.TOKEN_B || '',
};

const AUTOSAVE_DEBOUNCE_MS = 700;
const AUTOSAVE_FAST_MS = 120;
const RECONNECT_BASE_MS = 800;
const RECONNECT_MAX_MS = 10000;
const REMOTE_REFRESH_DEBOUNCE_MS = 350;

const el = (id) => document.getElementById(id);

const sharedRefs = {
    appBaseUrl: el('appBaseUrl'),
    supabaseUrl: el('supabaseUrl'),
    supabaseAnonKey: el('supabaseAnonKey'),
    caseId: el('caseId'),
    termSheetId: el('termSheetId'),
    saveConfigBtn: el('saveConfigBtn'),
    loadBothBtn: el('loadBothBtn'),
    connectBothBtn: el('connectBothBtn'),
    runRaceBtn: el('runRaceBtn'),
    globalStatus: el('globalStatus'),
};

const actorRefs = {
    a: {
        label: 'A',
        token: el('tokenA'),
        status: el('statusA'),
        realtime: el('realtimeA'),
        revision: el('revisionA'),
        draftStatus: el('draftStatusA'),
        presence: el('presenceA'),
        load: el('loadA'),
        connect: el('connectA'),
        disconnect: el('disconnectA'),
        save: el('saveA'),
        ready: el('readyA'),
        reopen: el('reopenA'),
        fields: {
            claimantName: el('claimantNameA'),
            claimantEntityType: el('claimantEntityTypeA'),
            claimantAddress: el('claimantAddressA'),
            respondentName: el('respondentNameA'),
            respondentEntityType: el('respondentEntityTypeA'),
            respondentAddress: el('respondentAddressA'),
            lumpSumAmount: el('lumpSumAmountA'),
            lumpSumDate: el('lumpSumDateA'),
            installmentPayments: el('installmentPaymentsA'),
        },
    },
    b: {
        label: 'B',
        token: el('tokenB'),
        status: el('statusB'),
        realtime: el('realtimeB'),
        revision: el('revisionB'),
        draftStatus: el('draftStatusB'),
        presence: el('presenceB'),
        load: el('loadB'),
        connect: el('connectB'),
        disconnect: el('disconnectB'),
        save: el('saveB'),
        ready: el('readyB'),
        reopen: el('reopenB'),
        fields: {
            claimantName: el('claimantNameB'),
            claimantEntityType: el('claimantEntityTypeB'),
            claimantAddress: el('claimantAddressB'),
            respondentName: el('respondentNameB'),
            respondentEntityType: el('respondentEntityTypeB'),
            respondentAddress: el('respondentAddressB'),
            lumpSumAmount: el('lumpSumAmountB'),
            lumpSumDate: el('lumpSumDateB'),
            installmentPayments: el('installmentPaymentsB'),
        },
    },
};

const sessions = {
    a: {
        revision: 0,
        collaborationStatus: '-',
        draft: {},
        supabase: null,
        channel: null,
        loaded: false,
        saveInFlight: false,
        pendingAutosave: false,
        autosaveTimer: null,
        lastSavedHash: '',
        needsRefreshAfterSave: false,
        reconnectTimer: null,
        reconnectAttempts: 0,
        manualDisconnect: false,
        remoteRefreshTimer: null,
        userId: null,
    },
    b: {
        revision: 0,
        collaborationStatus: '-',
        draft: {},
        supabase: null,
        channel: null,
        loaded: false,
        saveInFlight: false,
        pendingAutosave: false,
        autosaveTimer: null,
        lastSavedHash: '',
        needsRefreshAfterSave: false,
        reconnectTimer: null,
        reconnectAttempts: 0,
        manualDisconnect: false,
        remoteRefreshTimer: null,
        userId: null,
    },
};

function readStorage() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults };
    } catch {
        return { ...defaults };
    }
}

function writeStorage(patch) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readStorage(), ...patch }));
}

function normalizeBaseUrl(url) {
    return String(url || '').replace(/\/$/, '');
}

function toIsoNow() {
    return new Date().toISOString();
}

function safeJsonParse(raw, fallback = null) {
    try {
        return JSON.parse(raw);
    } catch {
        return fallback;
    }
}

function getUserIdFromToken(token) {
    try {
        const [, payloadPart] = String(token || '').split('.');
        if (!payloadPart) return null;

        const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
        const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
        const payloadJson = atob(padded);
        const payload = JSON.parse(payloadJson);
        return payload?.sub || null;
    } catch {
        return null;
    }
}

function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function log(actor, message, payload = null, level = 'log') {
    const prefix = `[Prototype ${actor.toUpperCase()}] ${message}`;
    if (payload === null) {
        console[level](prefix);
        return;
    }
    console[level](prefix, payload);
}

function setPill(element, text, tone = 'ok') {
    if (!element) return;
    element.textContent = text;
    element.classList.remove('warn', 'error');
    if (tone === 'warn') element.classList.add('warn');
    if (tone === 'error') element.classList.add('error');
}

function setGlobalStatus(text, tone = 'ok') {
    setPill(sharedRefs.globalStatus, text, tone);
}

function getSharedConfig() {
    return {
        appBaseUrl: normalizeBaseUrl(sharedRefs.appBaseUrl.value),
        supabaseUrl: normalizeBaseUrl(sharedRefs.supabaseUrl.value),
        supabaseAnonKey: sharedRefs.supabaseAnonKey.value.trim(),
        caseId: sharedRefs.caseId.value.trim(),
        termSheetId: sharedRefs.termSheetId.value.trim(),
    };
}

function getToken(actor) {
    return actorRefs[actor].token.value.trim();
}

function loadConfigToUi() {
    const config = readStorage();
    sharedRefs.appBaseUrl.value = config.appBaseUrl;
    sharedRefs.supabaseUrl.value = config.supabaseUrl;
    sharedRefs.supabaseAnonKey.value = config.supabaseAnonKey;
    sharedRefs.caseId.value = config.caseId;
    sharedRefs.termSheetId.value = config.termSheetId;
    actorRefs.a.token.value = config.tokenA;
    actorRefs.b.token.value = config.tokenB;
}

function saveConfigFromUi() {
    writeStorage({
        appBaseUrl: sharedRefs.appBaseUrl.value.trim(),
        supabaseUrl: sharedRefs.supabaseUrl.value.trim(),
        supabaseAnonKey: sharedRefs.supabaseAnonKey.value.trim(),
        caseId: sharedRefs.caseId.value.trim(),
        termSheetId: sharedRefs.termSheetId.value.trim(),
        tokenA: actorRefs.a.token.value.trim(),
        tokenB: actorRefs.b.token.value.trim(),
    });
}

function requireCaseConfig(actor) {
    const { appBaseUrl, caseId } = getSharedConfig();
    const token = getToken(actor);

    if (!appBaseUrl || !caseId || !token) {
        throw new Error('Missing appBaseUrl, caseId or token.');
    }

    return { appBaseUrl, caseId, token };
}

function requireTermSheetConfig(actor) {
    const { appBaseUrl, caseId, termSheetId } = getSharedConfig();
    const token = getToken(actor);

    if (!appBaseUrl || !caseId || !termSheetId || !token) {
        throw new Error('Missing appBaseUrl, caseId, termSheetId or token.');
    }

    return { appBaseUrl, caseId, termSheetId, token };
}

function buildTopic(caseId, termSheetId) {
    return `case:${caseId}:term_sheet:${termSheetId}`;
}

async function apiRequest(actor, method, url, body = null) {
    const token = getToken(actor);
    const headers = { Authorization: `Bearer ${token}` };
    const init = { method, headers };

    if (body !== null) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
    }

    log(actor, `${method} ${url}`, body);
    const res = await fetch(url, init);
    const payload = await res.json().catch(() => null);

    if (!res.ok) {
        const details = payload?.details
            ? safeJsonParse(payload.details, payload.details)
            : payload;
        log(actor, `Request failed (${res.status})`, details, 'error');
        throw new Error(JSON.stringify({ status: res.status, details }, null, 2));
    }

    return payload;
}

function updateSummary(actor) {
    const refs = actorRefs[actor];
    const session = sessions[actor];

    refs.revision.textContent = String(session.revision ?? '-');
    refs.draftStatus.textContent = session.collaborationStatus || '-';

    if (!session.channel) {
        refs.presence.textContent = '0';
        return;
    }

    const presenceState = session.channel.presenceState();
    const count = Object.values(presenceState).reduce((acc, entries) => {
        return acc + (Array.isArray(entries) ? entries.length : 0);
    }, 0);
    refs.presence.textContent = String(count);
}

function applyDraftToForm(actor, draft) {
    const fields = actorRefs[actor].fields;
    const parties = Array.isArray(draft?.parties) ? draft.parties : [];
    const claimant = parties.find((p) => p?.isClaimant === true) || {};
    const respondent = parties.find((p) => p?.isClaimant === false) || {};
    const payments = isRecord(draft?.payments) ? draft.payments : {};

    fields.claimantName.value = claimant.fullLegalName || '';
    fields.claimantEntityType.value = claimant.entityType === 'company' ? 'company' : 'individual';
    fields.claimantAddress.value = claimant.address || '';

    fields.respondentName.value = respondent.fullLegalName || '';
    fields.respondentEntityType.value = respondent.entityType === 'company'
        ? 'company'
        : 'individual';
    fields.respondentAddress.value = respondent.address || '';

    fields.lumpSumAmount.value = payments.lumpSumAmount ? String(payments.lumpSumAmount) : '';
    fields.lumpSumDate.value = payments.lumpSumDate ? String(payments.lumpSumDate) : '';
    fields.installmentPayments.checked = Boolean(payments.installmentPayments);
}

function pushSetOrUnset(operations, path, value) {
    if (value === null || value === undefined || value === '') {
        operations.push({ opType: 'unset', fieldPath: path });
        return;
    }

    operations.push({ opType: 'set', fieldPath: path, value });
}

function buildOperationsFromForm(actor) {
    const fields = actorRefs[actor].fields;
    const lumpSumAmount = fields.lumpSumAmount.value.trim();
    const lumpSumDate = fields.lumpSumDate.value.trim();

    const operations = [
        {
            opType: 'set',
            fieldPath: 'parties',
            value: [
                {
                    isClaimant: true,
                    fullLegalName: fields.claimantName.value.trim() || null,
                    entityType: fields.claimantEntityType.value,
                    address: fields.claimantAddress.value.trim() || null,
                },
                {
                    isClaimant: false,
                    fullLegalName: fields.respondentName.value.trim() || null,
                    entityType: fields.respondentEntityType.value,
                    address: fields.respondentAddress.value.trim() || null,
                },
            ],
        },
        {
            opType: 'set',
            fieldPath: 'payments.installmentPayments',
            value: Boolean(fields.installmentPayments.checked),
        },
        {
            opType: 'set',
            fieldPath: 'payments.lumpSumPayment',
            value: Boolean(lumpSumAmount || lumpSumDate),
        },
    ];

    pushSetOrUnset(operations, 'payments.lumpSumAmount', lumpSumAmount || null);
    pushSetOrUnset(operations, 'payments.lumpSumDate', lumpSumDate || null);
    return operations;
}

function buildFormHash(actor) {
    return JSON.stringify(buildOperationsFromForm(actor));
}

function clearAutosaveTimer(actor) {
    const session = sessions[actor];
    if (session.autosaveTimer) {
        clearTimeout(session.autosaveTimer);
        session.autosaveTimer = null;
    }
}

function clearReconnectTimer(actor) {
    const session = sessions[actor];
    if (session.reconnectTimer) {
        clearTimeout(session.reconnectTimer);
        session.reconnectTimer = null;
    }
}

function clearRemoteRefreshTimer(actor) {
    const session = sessions[actor];
    if (session.remoteRefreshTimer) {
        clearTimeout(session.remoteRefreshTimer);
        session.remoteRefreshTimer = null;
    }
}

function computeReconnectDelay(attempt) {
    return Math.min(RECONNECT_BASE_MS * (2 ** Math.max(0, attempt - 1)), RECONNECT_MAX_MS);
}

function scheduleReconnect(actor, reason) {
    const refs = actorRefs[actor];
    const session = sessions[actor];
    const { supabaseUrl, supabaseAnonKey, caseId, termSheetId } = getSharedConfig();
    const token = getToken(actor);

    if (session.manualDisconnect) return;
    if (session.reconnectTimer) return;
    if (!supabaseUrl || !supabaseAnonKey || !caseId || !termSheetId || !token) {
        setPill(refs.realtime, 'Realtime config missing', 'warn');
        return;
    }

    session.reconnectAttempts += 1;
    const delay = computeReconnectDelay(session.reconnectAttempts);

    setPill(refs.realtime, `Reconnecting (${session.reconnectAttempts})...`, 'warn');
    log(actor, `Scheduling reconnect in ${delay}ms`, {
        reason,
        attempt: session.reconnectAttempts,
    });

    session.reconnectTimer = setTimeout(async () => {
        session.reconnectTimer = null;

        if (session.manualDisconnect) return;

        await subscribeRealtime(actor, { reconnecting: true });
    }, delay);
}

function scheduleRemoteRefresh(actor) {
    const session = sessions[actor];

    clearRemoteRefreshTimer(actor);
    session.remoteRefreshTimer = setTimeout(async () => {
        session.remoteRefreshTimer = null;

        if (session.pendingAutosave || session.saveInFlight) {
            session.needsRefreshAfterSave = true;
            return;
        }

        await loadActiveDraft(actor);
    }, REMOTE_REFRESH_DEBOUNCE_MS);
}

function scheduleAutosave(actor, immediate = false) {
    const refs = actorRefs[actor];
    const session = sessions[actor];
    const { caseId, termSheetId } = getSharedConfig();

    if (!session.loaded || !caseId || !termSheetId) return;
    if (session.collaborationStatus !== 'draft') return;

    session.pendingAutosave = true;
    clearAutosaveTimer(actor);

    if (!session.saveInFlight) {
        setPill(refs.status, 'Unsaved changes', 'warn');
    }

    const delay = immediate ? AUTOSAVE_FAST_MS : AUTOSAVE_DEBOUNCE_MS;
    session.autosaveTimer = setTimeout(() => {
        void flushAutosave(actor, 'autosave');
    }, delay);
}

async function flushAutosave(actor, source = 'autosave') {
    const session = sessions[actor];

    if (!session.pendingAutosave || session.saveInFlight) return;

    const currentHash = buildFormHash(actor);
    if (currentHash === session.lastSavedHash) {
        session.pendingAutosave = false;
        clearAutosaveTimer(actor);
        return;
    }

    session.saveInFlight = true;
    clearAutosaveTimer(actor);

    const operations = buildOperationsFromForm(actor);
    const result = await patchDraft(actor, operations);

    if (result.ok) {
        session.lastSavedHash = buildFormHash(actor);
        session.pendingAutosave = false;

        if (source === 'autosave') {
            setPill(actorRefs[actor].status, `Auto-saved (rev ${session.revision})`);
        }
    } else {
        session.pendingAutosave = false;
    }

    session.saveInFlight = false;

    if (session.needsRefreshAfterSave && !session.pendingAutosave) {
        session.needsRefreshAfterSave = false;
        await loadActiveDraft(actor);
    }

    if (session.pendingAutosave) {
        void flushAutosave(actor, 'autosave');
    }
}

async function saveNow(actor) {
    const session = sessions[actor];
    const { caseId, termSheetId } = getSharedConfig();

    if (!session.loaded || !caseId || !termSheetId) {
        setPill(actorRefs[actor].status, 'Load draft first', 'warn');
        return;
    }

    if (session.collaborationStatus !== 'draft') {
        setPill(actorRefs[actor].status, 'Draft not editable', 'warn');
        return;
    }

    session.pendingAutosave = true;
    clearAutosaveTimer(actor);
    await flushAutosave(actor, 'manual');
}

async function loadActiveDraft(actor) {
    const refs = actorRefs[actor];
    const session = sessions[actor];

    try {
        const { appBaseUrl, caseId } = requireCaseConfig(actor);
        setPill(refs.status, 'Loading draft...');

        const response = await apiRequest(
            actor,
            'GET',
            `${appBaseUrl}/case/${caseId}/term-sheet/active-draft`,
        );

        const data = response?.data || {};
        session.revision = Number(data.revision || 0);
        session.collaborationStatus = data.collaborationStatus || '-';
        session.draft = isRecord(data.draft) ? data.draft : {};

        if (data.termSheetId) {
            sharedRefs.termSheetId.value = String(data.termSheetId);
            saveConfigFromUi();
        }

        applyDraftToForm(actor, session.draft);
        session.loaded = true;
        session.pendingAutosave = false;
        session.needsRefreshAfterSave = false;
        clearAutosaveTimer(actor);
        clearRemoteRefreshTimer(actor);
        session.lastSavedHash = buildFormHash(actor);
        updateSummary(actor);
        setPill(refs.status, `Draft loaded (rev ${session.revision})`);

        log(actor, 'Active draft loaded', data);
    } catch (error) {
        setPill(refs.status, 'Draft load failed', 'error');
        setGlobalStatus('Load failed', 'error');
        log(actor, 'Load draft failed', String(error), 'error');
    }
}

async function patchDraft(actor, operations, forcedBaseRevision = null) {
    const refs = actorRefs[actor];
    const session = sessions[actor];

    try {
        const { appBaseUrl, caseId, termSheetId } = requireTermSheetConfig(actor);
        const baseRevision = forcedBaseRevision ?? session.revision;
        setPill(refs.status, 'Saving...');

        const response = await apiRequest(
            actor,
            'PATCH',
            `${appBaseUrl}/case/${caseId}/term-sheet/${termSheetId}/draft`,
            { baseRevision, operations },
        );

        const data = response?.data || {};
        session.revision = Number(data.revision ?? baseRevision + 1);
        session.draft = isRecord(data.draft) ? data.draft : session.draft;
        session.collaborationStatus = data.collaborationStatus || session.collaborationStatus;

        applyDraftToForm(actor, session.draft);
        updateSummary(actor);
        setPill(refs.status, `Saved (rev ${session.revision})`);
        log(actor, 'Patch success', { baseRevision, operations, data });

        return { ok: true };
    } catch (error) {
        const raw = String(error);
        const isConflict = raw.includes('409');

        setPill(
            refs.status,
            isConflict ? 'Conflict (409)' : 'Save failed',
            isConflict ? 'warn' : 'error',
        );
        log(actor, 'Patch failed', raw, isConflict ? 'warn' : 'error');

        if (isConflict) {
            await loadActiveDraft(actor);
        }

        return { ok: false, error: raw };
    }
}

async function markReady(actor) {
    const refs = actorRefs[actor];
    const session = sessions[actor];

    try {
        const { appBaseUrl, caseId, termSheetId } = requireTermSheetConfig(actor);
        setPill(refs.status, 'Marking ready...');

        await apiRequest(
            actor,
            'POST',
            `${appBaseUrl}/case/${caseId}/term-sheet/${termSheetId}/draft/ready`,
            {},
        );

        clearAutosaveTimer(actor);
        session.pendingAutosave = false;
        session.collaborationStatus = 'ready_for_signature';
        updateSummary(actor);
        setPill(refs.status, 'Ready for signature', 'warn');
        log(actor, 'Draft marked ready');

        if (session.channel) {
            await sendBroadcast(actor, 'draft.state.changed', {
                actor,
                status: 'ready_for_signature',
                at: toIsoNow(),
            });
        }
    } catch (error) {
        setPill(refs.status, 'Mark ready failed', 'error');
        log(actor, 'Mark ready failed', String(error), 'error');
    }
}

async function reopenDraft(actor) {
    const refs = actorRefs[actor];
    const session = sessions[actor];

    try {
        const { appBaseUrl, caseId, termSheetId } = requireTermSheetConfig(actor);
        setPill(refs.status, 'Reopening draft...');

        await apiRequest(
            actor,
            'POST',
            `${appBaseUrl}/case/${caseId}/term-sheet/${termSheetId}/draft/reopen`,
            {},
        );

        session.collaborationStatus = 'draft';
        updateSummary(actor);
        setPill(refs.status, 'Draft reopened');
        log(actor, 'Draft reopened');

        await loadActiveDraft(actor);

        if (session.channel) {
            await sendBroadcast(actor, 'draft.state.changed', {
                actor,
                status: 'draft',
                at: toIsoNow(),
            });
        }
    } catch (error) {
        setPill(refs.status, 'Reopen failed', 'error');
        log(actor, 'Reopen failed', String(error), 'error');
    }
}

function attachRealtimeHandlers(actor, termSheetId) {
    const session = sessions[actor];

    session.channel.on(
        'postgres_changes',
        {
            event: 'INSERT',
            schema: 'public',
            table: 'term_sheet_edit_events',
            filter: `term_sheet_id=eq.${termSheetId}`,
        },
        async (payload) => {
            log(actor, 'Realtime DB event', payload);

            const eventActorUserId = payload?.new?.actor_user_id || null;
            if (eventActorUserId && session.userId && eventActorUserId === session.userId) {
                log(actor, 'Skipping self-originated DB event refresh', {
                    eventActorUserId,
                });
                return;
            }

            if (session.pendingAutosave || session.saveInFlight) {
                session.needsRefreshAfterSave = true;
                log(actor, 'Deferred draft refresh due to pending autosave');
                return;
            }

            scheduleRemoteRefresh(actor);
        },
    );

    session.channel.on('broadcast', { event: 'draft.state.changed' }, (payload) => {
        log(actor, 'Broadcast state changed', payload);

        if (session.pendingAutosave || session.saveInFlight) {
            session.needsRefreshAfterSave = true;
            return;
        }

        scheduleRemoteRefresh(actor);
    });

    session.channel.on('presence', { event: 'sync' }, () => {
        updateSummary(actor);
        log(actor, 'Presence sync');
    });

    session.channel.on('presence', { event: 'join' }, (payload) => {
        updateSummary(actor);
        log(actor, 'Presence join', payload);
    });

    session.channel.on('presence', { event: 'leave' }, (payload) => {
        updateSummary(actor);
        log(actor, 'Presence leave', payload);
    });
}

async function subscribeRealtime(actor, options = { reconnecting: false }) {
    const refs = actorRefs[actor];
    const session = sessions[actor];

    try {
        if (!getSharedConfig().termSheetId) {
            await loadActiveDraft(actor);
        }

        const { supabaseUrl, supabaseAnonKey, caseId, termSheetId } = getSharedConfig();
        const token = getToken(actor);

        if (!supabaseUrl || !supabaseAnonKey || !caseId || !termSheetId || !token) {
            throw new Error('Missing realtime config or token.');
        }

        session.manualDisconnect = false;
        clearReconnectTimer(actor);
        clearRemoteRefreshTimer(actor);
        await unsubscribeRealtime(actor, { manual: false, silent: true });

        session.supabase = createClient(supabaseUrl, supabaseAnonKey, {
            auth: { persistSession: false, autoRefreshToken: false },
        });
        session.supabase.realtime.setAuth(token);
        session.userId = getUserIdFromToken(token);

        const topic = buildTopic(caseId, termSheetId);
        session.channel = session.supabase.channel(topic, {
            config: {
                broadcast: { self: true },
                presence: { key: `${actor}-${Date.now()}` },
            },
        });

        attachRealtimeHandlers(actor, termSheetId);

        session.channel.subscribe(async (status) => {
            if (status === 'SUBSCRIBED') {
                setPill(refs.realtime, 'Realtime On');
                session.reconnectAttempts = 0;
                clearReconnectTimer(actor);
                log(actor, 'Realtime subscribed', { topic });

                if (session.pendingAutosave || session.saveInFlight) {
                    session.needsRefreshAfterSave = true;
                    log(actor, 'Deferred reconnect refresh due to pending local save');
                } else {
                    await loadActiveDraft(actor);
                }

                await trackPresence(actor, 'online');
                return;
            }

            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                setPill(refs.realtime, 'Realtime interrupted', 'warn');
                log(actor, 'Realtime interrupted', { status }, 'warn');
                scheduleReconnect(actor, status);
                return;
            }

            if (status === 'CLOSED') {
                if (session.manualDisconnect) {
                    setPill(refs.realtime, 'Realtime Off', 'warn');
                    return;
                }

                setPill(refs.realtime, 'Realtime closed', 'warn');
                scheduleReconnect(actor, status);
            }
        });
    } catch (error) {
        setPill(refs.realtime, 'Realtime Error', 'error');
        log(actor, 'Subscribe realtime failed', String(error), 'error');
        scheduleReconnect(actor, 'subscribe_failed');
    }
}

async function unsubscribeRealtime(actor, options = { manual: true, silent: false }) {
    const refs = actorRefs[actor];
    const session = sessions[actor];

    if (options.manual) {
        session.manualDisconnect = true;
        clearReconnectTimer(actor);
        clearRemoteRefreshTimer(actor);
    }

    if (!session.supabase || !session.channel) {
        if (!options.silent) {
            setPill(refs.realtime, 'Realtime Off', 'warn');
        }
        return;
    }

    try {
        await session.channel.untrack();
    } catch {
        // no-op
    }

    await session.supabase.removeChannel(session.channel);
    session.channel = null;
    session.supabase = null;
    session.userId = null;
    if (!options.silent) {
        setPill(refs.realtime, 'Realtime Off', 'warn');
    }
    updateSummary(actor);
    if (!options.silent) {
        log(actor, 'Realtime unsubscribed');
    }
}

async function trackPresence(actor, activity) {
    const session = sessions[actor];
    if (!session.channel) return;

    try {
        await session.channel.track({
            actor,
            activity,
            revision: session.revision,
            at: toIsoNow(),
        });
        updateSummary(actor);
    } catch (error) {
        log(actor, 'Presence track failed', String(error), 'error');
    }
}

async function sendBroadcast(actor, event, payload) {
    const session = sessions[actor];
    if (!session.channel) {
        throw new Error(`Client ${actor.toUpperCase()} is not subscribed.`);
    }

    const result = await session.channel.send({
        type: 'broadcast',
        event,
        payload,
    });

    log(actor, `Broadcast sent (${event})`, { payload, result });
}

async function runRace() {
    try {
        setGlobalStatus('Running race...', 'warn');
        await loadActiveDraft('a');
        await loadActiveDraft('b');

        const baseRevision = sessions.a.revision;
        const opsA = buildOperationsFromForm('a');
        const opsB = buildOperationsFromForm('b');

        const [resultA, resultB] = await Promise.all([
            patchDraft('a', opsA, baseRevision),
            patchDraft('b', opsB, baseRevision),
        ]);

        log('a', 'Race result', { resultA, resultB });
        log('b', 'Race result', { resultA, resultB });
        setGlobalStatus('Race complete', 'warn');
    } catch (error) {
        setGlobalStatus('Race failed', 'error');
        log('a', 'Race failed', String(error), 'error');
    }
}

async function loadBoth() {
    await Promise.all([loadActiveDraft('a'), loadActiveDraft('b')]);
}

async function connectBoth() {
    await Promise.all([subscribeRealtime('a'), subscribeRealtime('b')]);
}

function bindEvents() {
    sharedRefs.saveConfigBtn.addEventListener('click', () => {
        saveConfigFromUi();
        setGlobalStatus('Config saved');
    });

    sharedRefs.loadBothBtn.addEventListener('click', async () => {
        saveConfigFromUi();
        await loadBoth();
    });

    sharedRefs.connectBothBtn.addEventListener('click', async () => {
        saveConfigFromUi();
        await connectBoth();
    });

    sharedRefs.runRaceBtn.addEventListener('click', async () => {
        saveConfigFromUi();
        await runRace();
    });

    for (const actor of ['a', 'b']) {
        const refs = actorRefs[actor];

        refs.token.addEventListener('change', saveConfigFromUi);

        refs.load.addEventListener('click', async () => {
            saveConfigFromUi();
            await loadActiveDraft(actor);
        });

        refs.connect.addEventListener('click', async () => {
            saveConfigFromUi();
            await subscribeRealtime(actor);
        });

        refs.disconnect.addEventListener('click', async () => {
            await unsubscribeRealtime(actor);
        });

        refs.save.addEventListener('click', async () => {
            saveConfigFromUi();
            await saveNow(actor);
        });

        refs.ready.addEventListener('click', async () => {
            saveConfigFromUi();
            await markReady(actor);
        });

        refs.reopen.addEventListener('click', async () => {
            saveConfigFromUi();
            await reopenDraft(actor);
        });

        const fieldValues = Object.values(refs.fields);
        for (const input of fieldValues) {
            if (!input) continue;

            input.addEventListener('input', () => {
                scheduleAutosave(actor, false);
            });

            input.addEventListener('change', () => {
                const fastSaveInputTypes = ['checkbox', 'date'];
                const isFast = input.tagName === 'SELECT' ||
                    fastSaveInputTypes.includes(input.type);
                scheduleAutosave(actor, isFast);
            });

            input.addEventListener('blur', () => {
                scheduleAutosave(actor, true);
            });
        }
    }

    window.addEventListener('beforeunload', async () => {
        if (sessions.a.pendingAutosave) {
            void flushAutosave('a', 'manual');
        }
        if (sessions.b.pendingAutosave) {
            void flushAutosave('b', 'manual');
        }
        await unsubscribeRealtime('a');
        await unsubscribeRealtime('b');
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            if (sessions.a.pendingAutosave) void flushAutosave('a', 'manual');
            if (sessions.b.pendingAutosave) void flushAutosave('b', 'manual');
        }
    });
}

loadConfigToUi();
bindEvents();
updateSummary('a');
updateSummary('b');
setGlobalStatus('Ready');
log('a', 'Prototype initialized');
