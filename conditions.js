/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE.
 */
// conditions.js — what the public bridge conditions page (/conditions) needs, from the report server.js already collects.
// kind sorts the Mackinac Bridge Authority's own status line into what the page knows how to explain. It goes by their words,
// not by their level numbers. Anything it does not recognize is 'other': the page then shows their message in full, as written.
function kind(status) {
  const s = String(status || '');
  if (/partial/i.test(s) && /clos/i.test(s)) return 'partial';
  if (/clos/i.test(s) && !/lane|shoulder|ramp|reopen|re-open/i.test(s)) return 'closed';
  if (/escort/i.test(s)) return 'escort';
  if (/wind/i.test(s) && /warning|advisory/i.test(s)) return 'wind';
  if (/fog/i.test(s)) return 'fog';
  if (/all clear/i.test(s)) return 'clear';
  return 'other';
}
// full: what /api/bridge-conditions answers. since: when the status that is up now began, as far as we saw it.
function publicReport(full) {
  const log = (full.history || []).map(h => ({ at: h.at, status: h.status, kind: kind(h.status) })), last = (full.history || [])[0];
  const now = full.current || (last && { level: last.level, status: last.status, posted: last.posted, paragraphs: last.paragraphs }) || null;
  let since = null; if (now) for (const h of log) { if (h.status !== now.status) break; since = h.at; }
  return { source: full.source, now: now && { ...now, kind: kind(now.status) }, since, checkedAt: full.checkedAt || null, lastOkAt: full.lastOkAt || null, log: log.filter((h, i) => !log[i + 1] || log[i + 1].status !== h.status) };
}
module.exports = { kind, publicReport };
