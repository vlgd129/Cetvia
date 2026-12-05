'use strict';

const { randomUUID } = require('node:crypto');
const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function boundedSet(map, id, value, max) {
  map.set(id, value);
  if (map.size > max) map.delete(map.keys().next().value);
}

// The HTTP endpoint returns a fresh delivery ID inside qq_say_panel's own tool result.
// Only this tool can link an early panel row to a completed DSH turn.
function panelDelivery(event, panelCalls) {
  const d = event.data;
  if (event.type === 'tool/call' && typeof d?.callId === 'string') {
    if (panelCalls.has(d.callId)) panelCalls.set(d.callId, null);
    else if (/(?:^|__)qq_say_panel$/.test(d.name) && panelCalls.size < 64) panelCalls.set(d.callId, d.step);
    return;
  }
  const msg = d?.message, id = msg?.source?.callId;
  if (event.type !== 'tool/result' || !panelCalls.has(id) || panelCalls.get(id) === null ||
      panelCalls.get(id) !== d.step || msg.role !== 'tool' || msg.source.kind !== 'tool' || msg.isError || d.error ||
      (msg.toolCallId !== undefined && msg.toolCallId !== id)) return;
  panelCalls.set(id, null);
  const text = msg.content?.[0]?.text;
  if (typeof text !== 'string' || text.length > 4096) return;
  try {
    const result = JSON.parse(text);
    if (result.ok === true && result.delivered === true && validId.test(result.panelDeliveryId)) return result.panelDeliveryId;
  } catch { /* Older tool implementations may return plain text. */ }
}

function createConsoleReceipts({createTurnReceipts, cleanReceipt}) {
  const pending = new Map(), turns = new Map(), deliveries = new Map();
  function submit(session, key, rid) {
    if (validId.test(rid)) boundedSet(pending,rid,{session,key},256);
  }
  function sent(key) {
    const id = randomUUID();
    boundedSet(deliveries,id,key,256);
    return id;
  }
  function observe(session, key, event) {
    const d = event?.data;
    if (!d) return;
    if (event.type === 'turn/start') {
      const duplicate = turns.get(session)?.turn === d.turn;
      boundedSet(turns,session,{turn:d.turn, users:0, ambiguous:duplicate, receipts:createTurnReceipts(), panelCalls:new Map(), panelIds:new Set()},128);
      return;
    }
    const turn = turns.get(session);
    if (!turn || !Number.isSafeInteger(turn.turn)) return;
    if (event.type === 'user/message') {
      if (d.turn !== undefined && d.turn !== turn.turn) { turn.ambiguous = true; return; }
      turn.users++;
      const rid = d.source?.rpcId, request = pending.get(rid);
      if (d.source?.kind === 'user' && request?.session === session && request.key === key) {
        turn.rid = rid;
        pending.delete(rid);
      } else turn.ambiguous = true;
      return;
    }
    if (d.turn !== turn.turn) {
      // The bridge's text collector is keyed by turn. An overlapping assistant body is not proof of ownership.
      if (event.type === 'assistant/message') turn.ambiguous = true;
      return;
    }
    if (turn.rid && turn.users === 1 && !turn.ambiguous) {
      turn.receipts.observe(event);
      const id = panelDelivery(event, turn.panelCalls);
      if (id) turn.panelIds.add(id);
      // This field is projected by the owner-approved pairing host, outside message.content.
      if (event.type === 'assistant/message' && Array.isArray(d.cetviaPairedReceipts)) {
        turn.projected = d.cetviaPairedReceipts.slice(0,24).map(cleanReceipt).filter(Boolean);
        for (const id of (Array.isArray(d.cetviaPanelDeliveries) ? d.cetviaPanelDeliveries : []).slice(0,24))
          if (validId.test(id)) turn.panelIds.add(id);
      }
    }
    if (event.type !== 'turn/end') return;
    turns.delete(session);
    if (d.reason?.kind !== 'completed' || !turn.rid || turn.ambiguous || turn.users !== 1) return;
    const ids = [...turn.panelIds].filter(id => deliveries.get(id) === key);
    for (const id of ids) deliveries.delete(id);
    return {requestId:turn.rid, key, toolReceipts:turn.projected ?? turn.receipts.list(), panelIds:ids};
  }
  function reject(rid) {
    pending.delete(rid);
    for (const turn of turns.values()) if (turn.rid === rid) turn.ambiguous = true;
  }
  return { submit, sent, observe, reject, reset(){turns.clear();pending.clear();deliveries.clear();} };
}

module.exports = { createConsoleReceipts, panelDelivery };

