/**
 * Hospital socket reducer, pure so the merge rules are testable without a
 * browser. A request is in `offers` only while this hospital has a pending
 * offer, and in `active` only while it holds the lock.
 */

export function upsertById(list = [], item) {
  if (!item?.id) return list;
  const index = list.findIndex((entry) => entry.id === item.id);
  if (index === -1) return [item, ...list];
  const next = [...list];
  next[index] = item;
  return next;
}

export function removeById(list = [], id) {
  return list.filter((entry) => entry.id !== id);
}

function upsertAlert(alerts = [], alert) {
  if (!alert?.id) return alerts;
  const without = alerts.filter((entry) => entry.id !== alert.id);
  return [alert, ...without].slice(0, 30);
}

function meta(view, payload) {
  return {
    serverTime: payload?.serverTime ?? view.serverTime,
    seq: Math.max(view.seq ?? 0, payload?.seq ?? 0),
  };
}

export function applyHospitalEvent(view, event, payload) {
  if (!view) return view;
  if (event === "state:snapshot") {
    return payload?.role === "HOSPITAL" ? payload : view;
  }
  if (event === "state:in-sync" || event === "audit:appended") return view;

  const base = { ...view, ...meta(view, payload) };

  if (event === "offer:new") {
    const request = payload?.request;
    if (!request?.id) return base;
    return {
      ...base,
      offers: upsertById(base.offers, request),
      active: removeById(base.active, request.id),
    };
  }

  if (event === "offer:cancelled") {
    if (!payload?.requestId) return base;
    return { ...base, offers: removeById(base.offers, payload.requestId) };
  }

  if (event === "request:updated" || event === "watchdog:prompt") {
    const request = payload?.request;
    if (!request?.id) return base;

    const hasPending = (request.offers ?? []).some(
      (offer) =>
        offer.hospitalId === view.hospital?.id && offer.status === "PENDING",
    );
    const isOffer = request.state === "OFFERED" && hasPending;
    const isActive = request.state === "PRE_ACCEPTED" || request.state === "LOCKED";

    return {
      ...base,
      offers: isOffer ? upsertById(base.offers, request) : removeById(base.offers, request.id),
      active: isActive ? upsertById(base.active, request) : removeById(base.active, request.id),
    };
  }

  if (event === "pool:updated") {
    const pool = payload?.pool;
    if (!pool?.bedClass) return base;
    return {
      ...base,
      hospital: {
        ...base.hospital,
        pools: { ...base.hospital?.pools, [pool.bedClass]: pool },
      },
    };
  }

  if (event === "alert:new") {
    return { ...base, alerts: upsertAlert(base.alerts, payload?.alert) };
  }

  return base;
}
