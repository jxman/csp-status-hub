// Rename detection for check-status.ts's incident diff.
//
// check-status.ts treats an id that vanished since the last poll as
// resolved and an unfamiliar id as new. That's wrong when a provider edits
// an ongoing incident in a way that changes the id we derive for it —
// Azure's feed has no stable incident id, so azureFetcher.ts fingerprints
// its <category> tags (or title), and the fingerprint changes whenever
// Microsoft retitles an incident or widens its scope. Two observed cases:
//
//  - 2026-09-29: Microsoft retitled a live incident and swapped its category
//    mid-incident. The id changed in one poll (old gone, new present).
//  - 2026-12-13: an Azure Storage incident was first published with no
//    category tags and a startTime of its publish time (18:57:30), then
//    re-published with tags and the real impact start (18:00:00) — same
//    title. The new entry appeared a poll before the old one left the feed,
//    so the two overlapped for ~5 minutes: a false "new incident" at 19:07
//    and a false "resolved" at 19:12.
//
// Matching signals, in order: the provider's startTime (describes the
// incident, not the wording, so it survives headline edits) and, for Azure
// only, the exact title (survives a startTime correction). A pair only counts
// when the signal is unambiguous on both sides — if two incidents on either
// side share it, none of them are paired and they fall through to the normal
// resolved/new handling.

import type { Incident } from '../../src/types/status.js';

export type IncidentRenameKind = 'rename' | 'overlap-new' | 'overlap-resolved';

export interface IncidentRename {
  fromId: string;
  toId: string;
  kind: IncidentRenameKind;
}

export interface MatchOptions {
  // Also pair on an identical (case-insensitive) title. Only safe where the
  // provider's ids are unstable fingerprints (Azure); AWS/GCP/OCI have stable
  // ids, so they never need it and could have genuinely distinct same-titled
  // incidents.
  matchOnTitle?: boolean;
}

type KeyFn = (incident: Incident | undefined) => string | null;

const startKey: KeyFn = (incident) => {
  if (!incident?.startTime) return null;
  const ms = new Date(incident.startTime).getTime();
  return Number.isNaN(ms) ? null : `start:${ms}`;
};

const titleKey: KeyFn = (incident) => {
  const title = incident?.title?.trim().toLowerCase();
  return title ? `title:${title}` : null;
};

function keyFns(options: MatchOptions): KeyFn[] {
  return options.matchOnTitle ? [startKey, titleKey] : [startKey];
}

function groupByKey(ids: string[], lookup: Record<string, Incident>, key: KeyFn): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const k = key(lookup[id]);
    if (k === null) continue;
    groups.set(k, [...(groups.get(k) ?? []), id]);
  }
  return groups;
}

// Pairs ids that are the only holder of a key on both sides. Each id is used
// at most once; later keys only see what earlier keys left unpaired.
function pairUnambiguous(
  fromIds: string[],
  toIds: string[],
  fromLookup: Record<string, Incident>,
  toLookup: Record<string, Incident>,
  keys: KeyFn[],
  kind: IncidentRenameKind
): IncidentRename[] {
  const pairs: IncidentRename[] = [];
  const usedFrom = new Set<string>();
  const usedTo = new Set<string>();
  for (const key of keys) {
    const from = groupByKey(fromIds.filter((id) => !usedFrom.has(id)), fromLookup, key);
    const to = groupByKey(toIds.filter((id) => !usedTo.has(id)), toLookup, key);
    for (const [k, fromGroup] of from) {
      const toGroup = to.get(k);
      if (fromGroup.length === 1 && toGroup?.length === 1) {
        pairs.push({ fromId: fromGroup[0], toId: toGroup[0], kind });
        usedFrom.add(fromGroup[0]);
        usedTo.add(toGroup[0]);
      }
    }
  }
  return pairs;
}

// Same-poll rename: an id vanished and a new id appeared in this poll.
export function matchRenamedIncidents(
  resolvedIds: string[],
  newIds: string[],
  previousSnapshots: Record<string, Incident>,
  currentSnapshots: Record<string, Incident>,
  options: MatchOptions = {}
): IncidentRename[] {
  return pairUnambiguous(resolvedIds, newIds, previousSnapshots, currentSnapshots, keyFns(options), 'rename');
}

export interface OverlapMatches {
  // A new id that is really an update of an incident that is still active
  // (its id is in both polls): fromId is the surviving id, toId the new one.
  newIds: IncidentRename[];
  // A vanished id whose incident is still active under another id: fromId is
  // the vanished id, toId the active one.
  resolvedIds: IncidentRename[];
}

// Cross-poll overlap: the provider published the edited entry before dropping
// the old one, so the old and new ids coexisted for a poll or more. The
// same-poll matcher can't see that — the new id appears in one poll and the
// old one vanishes in a later one.
//
// Matches on identical title only, never startTime. Here the old id is still
// live (or a live id is being compared against), so a shared startTime is too
// weak: two genuinely separate incidents can begin at the same minute, and a
// startTime match would swallow the second one's "new incident" email or the
// first one's "resolved" email.
export function matchOverlappingIncidents(
  unpairedResolvedIds: string[],
  unpairedNewIds: string[],
  activeIds: string[],
  survivorIds: string[],
  previousSnapshots: Record<string, Incident>,
  currentSnapshots: Record<string, Incident>
): OverlapMatches {
  const keys = [titleKey];
  return {
    newIds: pairUnambiguous(survivorIds, unpairedNewIds, currentSnapshots, currentSnapshots, keys, 'overlap-new'),
    resolvedIds: pairUnambiguous(unpairedResolvedIds, activeIds, previousSnapshots, currentSnapshots, keys, 'overlap-resolved'),
  };
}
