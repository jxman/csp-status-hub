# Cloud Provider Status Dashboard — Claude Code Handoff Document

**Project Codename:** `csp-status-hub`  
**Author:** John Xanthopoulos  
**Date:** 2026-05-08 (rev 4 — AWS confirmed CORS-permissive; moved to direct browser fetch)

> **Scope update (2026-07):** Section 1's "Out of Scope" list below reflects
> the *original* kickoff decision and is left as a historical record. Alerting
> and subscriptions are now in scope and built — see
> [`README.md`](./README.md)'s **Alerts & Admin** section for that feature's
> architecture, data model, and as-built notes (previously its own
> `docs/ALERTS-DESIGN.md`, consolidated into the README once the feature went
> live). This document still accurately describes the dashboard itself (data
> sources, fetchers, unified schema).
>
> **Scope update (2026-08):** an AI-generated per-incident briefing feature
> ("Incident Briefing Engine" / the dashboard's "AI Insight" panel) was also
> never part of this doc's original scope and has since shipped in full
> (Bedrock-generated technical + executive briefs, branded PDF export,
> outage-email deep links, admin run history/retry/settings). See
> [`README.md`](./README.md)'s **Alerts & Admin → Incident Briefing Engine**
> section for its architecture and as-built notes; that section also covers
> two later revisions — the dashboard was changed to show only the single
> latest brief per incident (no version stepper), and its PDF export had a
> body-text spacing bug fixed and gained a "Powered by Synepho" footer line.
>
> **Scope update (2026-09-29):** AI briefs are now *structured* rather than
> free-form markdown: the model fills fixed fields (urgency-tagged next
> actions, resiliency questions, an executive bottom line, etc.) and the
> dashboard and PDF render them with a fixed urgency color scale
> (immediate/high/medium/monitor → red/orange/amber/blue). Stored in
> `incident_analysis.briefs_structured` (migration 007). See `README.md`'s
> **Structured briefs** section. Production model is now **Claude Sonnet 4.6**
> (`us.anthropic.claude-sonnet-4-6`); Sonnet 5/5.5 access is still pending
> with AWS support (see the Marketplace IAM row in §9).
>
> **Scope update (2026-10-01):** five changes shipped together; see the
> README sections named below and the 2026-10-01 rows in §9.
> - **Past incidents (90-day history):** resolved incidents are saved to
>   Postgres `incident_history` (migration 008) and shown in a collapsed
>   "Past incidents" section with links to their AI briefs. Purged after 90
>   days by `cleanup.ts`. README: **Past incidents (90-day history)**.
> - **Admin AI Run History cleanup is per run:** `api/_lib/runRetention.ts`
>   labels every run (Active / Past / Recent / Superseded / Failed · kept /
>   Failed · resolved / Unlinked). "Clean up unused (N)" keeps only each
>   linked incident's newest complete brief and recent unresolved
>   failures. README: **Per-run retention cleanup**.
> - **Vercel BotID removed:** sign-ups now rely on a honeypot field plus
>   per-email and daily limits (`api/_lib/signupLimits.ts`). README:
>   **Sign-up & confirmation**.
> - **More sign-up entry points:** a labelled "Get alerts" header button, a
>   link in the all-clear message, "Alert me about <provider>" on active
>   incident cards, and a shareable `/?subscribe=1[&provider=]` link. Each
>   is tracked with GA4 `subscribe_open` / `subscribe_success` events
>   carrying a `source`. README: **Observability**.
> - **Security pass (Snyk):** Vite 6 → 7, ESLint 9 → 10, npm `overrides`
>   for `@vercel/node`'s nested dependencies, and a `.snyk` policy. Admin
>   PDF links now go through an id-based redirect
>   (`/api/admin/analysis-admin?resource=pdf`). Workspace-wide dependency
>   and code scans report 0 open issues.
>
> **Scope update (2026-10-23, v1.4.0):** SEO work and provider pages; see
> `README.md`'s **Provider pages and SEO** section and the v1.4.0 entry in
> `CHANGELOG.md`.
> - **Provider pages:** `/aws`, `/azure`, `/gcp`, `/oci` filter the whole
>   dashboard to one provider (card, summary, incidents, past incidents via
>   `/api/incidents/history?provider=`). A filter bar switches between them
>   and `/` with `pushState`. The build writes `dist/<slug>.html` per provider
>   with its own head tags and crawler text (`src/seo/providerPages.ts`,
>   `providerPagesPlugin` in `vite.config.ts`); `vercel.json` rewrites only
>   `/admin`, `/manage` and these four paths, so anything else is a real 404.
> - **Sign-up form:** starts on "All providers" unless opened for a specific
>   provider; the individual boxes switch away from All instead of being
>   locked by it.
> - **SEO basics:** `<h2>` section headings, 59 KB JPEG social image,
>   build-time `sitemap.xml`, and a longer static fallback in `index.html`.

---

## 1. Project Overview

Build a **client-first, serverless-backed** React web application displaying real-time operational status for AWS, Azure, GCP, and OCI in a single unified view. Primary audience: cloud engineers and technical leaders who need a quick read on cloud provider health. Data freshness is the priority — the app shows current status at time of viewing with auto-refresh.

**In Scope:**
- Current status per provider at page load, with auto-refresh polling (60s default)
- **Region-level AND service-level** status breakdown per provider
- Active incident list with affected services and regions
- Color-coded status: Operational (green), Degraded (yellow), Outage (red), Unknown (gray)
- Link-through to official vendor status pages

**Out of Scope:**
- Historical incident lookup, alerting, subscriptions
- Authenticated per-account health (AWS Health API, Azure Service Health ARM API)
- User authentication on the dashboard itself

---

## 2. Architecture — Mostly Client-Side + One Serverless Function

### Decision Summary

| Choice | Selected |
|---|---|
| Frontend | React + Vite |
| Backend | No persistent server — one serverless function (Azure only) |
| Deployment | Vercel (native Vite + `/api` serverless routes, free tier) |
| Status granularity | Region + service level |
| Styling | Tailwind CSS |
| Language | TypeScript |

### CORS Test Results (confirmed in browser DevTools)

Three of the four providers are CORS-permissive and can be fetched directly from the browser. Only Azure requires a serverless proxy.

| Provider | URL | CORS Result |
|---|---|---|
| AWS | `https://status.aws.amazon.com/rss/all.rss` | ✅ Confirmed — `fetch()` returns 200 |
| GCP | `https://status.cloud.google.com/incidents.json` | ✅ Confirmed |
| OCI | `https://ocistatus.oraclecloud.com/api/v2/status.json` | ✅ Confirmed |
| Azure | `https://rssfeed.azure.status.microsoft/en-us/status/feed/` | ❌ Blocked — proxy required |

### Data Fetching Architecture

```
React Client (Vite SPA)
        │
        ├─── Direct fetch (browser → CSP) ──────────────────────────────────────┐
        │       AWS:   https://status.aws.amazon.com/rss/all.rss    CORS ✅     │
        │       GCP:   https://status.cloud.google.com/incidents.json CORS ✅   │
        │       OCI:   https://ocistatus.oraclecloud.com/api/v2/status.json ✅  │
        │                                                                        │
        └─── Serverless proxy (browser → Vercel fn → CSP) ─────────────────────┘
                Azure only: /api/status/azure → rssfeed.azure.status.microsoft/...

                Vercel function handles:
                  fetch → Atom XML parse → normalize → return JSON
```

All four data paths deliver normalized JSON in the **same unified schema** to the React client. Azure is the only provider requiring a serverless function.

### Folder Structure

```
csp-status-hub/
├── claude.md                         ← This file
├── README.md
├── package.json
├── vite.config.ts
├── tailwind.config.ts
├── tsconfig.json
├── vercel.json                       ← Rewrites + function config
│
├── api/                              ← Vercel serverless functions (Node.js runtime)
│   ├── status/
│   │   └── azure.ts                  ← Azure only: fetch Atom feed, parse, normalize
│   └── _lib/
│       ├── azureFetcher.ts           ← Azure Atom fetch + parse logic
│       ├── normalizer.ts             ← Maps Atom format → unified schema
│       └── types.ts                  ← Shared TypeScript interfaces
│
├── src/                              ← React frontend
│   ├── main.tsx
│   ├── App.tsx
│   ├── components/
│   │   ├── StatusHeader.tsx          ← Timestamp, refresh button, countdown
│   │   ├── ProviderGrid.tsx          ← 4-column layout
│   │   ├── ProviderPanel.tsx         ← Expandable per-CSP panel
│   │   ├── RegionTable.tsx           ← Region × Service status matrix
│   │   ├── IncidentList.tsx          ← Active incidents across all providers
│   │   ├── IncidentCard.tsx          ← Per-incident detail row
│   │   ├── StatusBadge.tsx           ← Reusable color-coded pill
│   │   ├── ServiceRow.tsx            ← Single service status row within a region
│   │   └── ErrorState.tsx            ← Per-provider failure fallback
│   ├── hooks/
│   │   └── useStatusPolling.ts       ← Polling orchestration + state for all four providers
│   ├── fetchers/
│   │   ├── awsFetcher.ts             ← Browser-side AWS all.rss fetch + XML parse + normalize
│   │   ├── gcpFetcher.ts             ← Browser-side GCP fetch + normalize
│   │   └── ociFetcher.ts             ← Browser-side OCI fetch + normalize
│   ├── types/
│   │   └── status.ts                 ← Unified schema types (shared with api/)
│   └── utils/
│       ├── statusHelpers.ts          ← Status → color/label mapping
│       └── formatters.ts             ← Date/time formatting
│
└── public/
    └── logos/                        ← AWS, Azure, GCP, OCI SVG logos
```

### `vercel.json` Configuration

```json
{
  "rewrites": [
    { "source": "/api/:path*", "destination": "/api/:path*" }
  ],
  "functions": {
    "api/**/*.ts": {
      "runtime": "nodejs20.x",
      "maxDuration": 10
    }
  }
}
```

---

## 3. Data Source Research — Full Detail

### 3.1 AWS — Amazon Web Services

| Attribute | Detail |
|---|---|
| **Public Dashboard** | `https://status.aws.amazon.com/` |
| **Data Format** | RSS/XML — single aggregated feed |
| **Feed URL** | `https://status.aws.amazon.com/rss/all.rss` |
| **Auth Required** | No |
| **CORS from Browser** | ✅ Confirmed — `fetch()` returns HTTP 200 directly from browser |
| **Feed TTL** | 5 minutes (AWS-specified — poll no more frequently than this) |
| **Authenticated API** | AWS Health API (requires IAM + Business/Enterprise Support plan) |

**Why `all.rss` instead of per-service/per-region feeds:**

`https://status.aws.amazon.com/rss/all.rss` is a single aggregated feed covering all services across all regions. This replaces what would otherwise be 100+ individual RSS requests (one per service per region combination). AWS maintains this feed with a TTL of 5 minutes and it is the same data that populates the public status dashboard. CORS is permissive — confirmed via browser `fetch()` returning HTTP 200 — so this is fetched directly from the React client with no proxy needed.

**Coverage note:** Like Azure's public page, `all.rss` reflects incidents that AWS determines meet the threshold for public broadcast — typically significant, widespread events. Minor single-service degradations may only appear in individual per-service RSS feeds (e.g., `rss/ec2-us-east-1.rss`). For this dashboard's audience (leadership + engineering quick reference), `all.rss` coverage is appropriate. This should be disclosed in the UI.

**GUID format — extracting service and region:**

Each `<guid>` in the feed follows a consistent pattern that encodes service and region:

```
https://status.aws.amazon.com/#{service_or_multipleservices}-{region}_{unix_timestamp}
```

Examples from live feed:
```
#multipleservices-me-south-1_1772556000    → multiple services, ME-SOUTH-1
#multipleservices-me-central-1_1772554485 → multiple services, ME-CENTRAL-1
#ec2-us-east-1_1234567890                 → EC2, US-EAST-1
#s3-eu-west-1_1234567890                  → S3, EU-WEST-1
```

Parsing logic (TypeScript):
```typescript
// Known AWS region suffixes — needed to correctly split service from region
// because both can contain hyphens (e.g. "ap-southeast-1", "elasticloadbalancing")
const AWS_REGIONS = new Set([
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
  'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-central-1',
  'eu-central-2', 'eu-north-1', 'eu-south-1', 'eu-south-2',
  'ap-southeast-1', 'ap-southeast-2', 'ap-southeast-3', 'ap-southeast-4',
  'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3',
  'ap-south-1', 'ap-south-2', 'ap-east-1',
  'sa-east-1', 'ca-central-1', 'ca-west-1',
  'me-south-1', 'me-central-1',
  'af-south-1', 'il-central-1',
  'us-gov-east-1', 'us-gov-west-1',
]);

function parseGuid(guid: string): { service: string; region: string } {
  const fragment = guid.split('#')[1] ?? '';           // "ec2-us-east-1_1234567890"
  const withoutTimestamp = fragment.split('_')[0];     // "ec2-us-east-1"

  for (const region of AWS_REGIONS) {
    const suffix = `-${region}`;
    if (withoutTimestamp.endsWith(suffix)) {
      const service = withoutTimestamp.slice(0, -suffix.length) || 'multipleservices';
      return { service, region };
    }
  }
  // Global/edge services (CloudFront, Route 53, IAM) have no region segment
  // in their GUID at all — e.g. "#cloudfront_1784201243". Label these
  // region "global" rather than falling through to "unknown".
  if (withoutTimestamp) return { service: withoutTimestamp, region: 'global' };
  return { service: 'unknown', region: 'unknown' };
}
```

**⚠️ Important: Items are incident UPDATES, not incidents**

The `all.rss` feed emits a new `<item>` for **every update** to an ongoing incident — not one item per incident. A major outage that lasts 12 hours with hourly updates will produce 12+ items in the feed, all sharing the same service and region in their GUIDs but with different timestamps.

The fetcher must deduplicate:
1. Group all `<item>` elements by their GUID base (strip the `_{timestamp}` suffix)
2. Within each group, keep only the item with the **most recent** `<pubDate>`
3. That latest item represents the current state of that incident

```typescript
function deduplicateItems(items: RssItem[]): RssItem[] {
  const groups = new Map<string, RssItem>();
  for (const item of items) {
    const base = item.guid.replace(/_\d+$/, '');   // strip trailing _timestamp
    const existing = groups.get(base);
    if (!existing || new Date(item.pubDate) > new Date(existing.pubDate)) {
      groups.set(base, item);
    }
  }
  return Array.from(groups.values());
}
```

**Title keyword → status mapping:**

| `<title>` prefix | Mapped Status |
|---|---|
| `Service disruption` | `outage` |
| `Service impact` | `degraded` |
| `Performance issues` | `degraded` |
| `Informational` | `notice` |
| No active items | `operational` |

**Client-side fetch behavior (`src/fetchers/awsFetcher.ts`):**
1. Fetch `https://status.aws.amazon.com/rss/all.rss` directly from browser — **one HTTP call, no proxy**
2. Parse XML with `fast-xml-parser` (runs in browser via npm bundle)
3. Extract all `<item>` elements
4. Deduplicate: group by GUID base, keep most recent `<pubDate>` per group
5. For each deduplicated item: parse service + region from GUID, infer status from title
6. Aggregate into `ProviderStatus` with `RegionStatus[]` containing `ServiceStatus[]`
7. Return normalized `ProviderStatus`

---

### 3.2 Azure — Microsoft Azure

| Attribute | Detail |
|---|---|
| **Public Dashboard** | `https://azure.status.microsoft/` |
| **Data Format** | Atom/XML |
| **Feed URL** | `https://rssfeed.azure.status.microsoft/en-us/status/feed/` |
| **Auth Required** | No |
| **CORS from Browser** | ❌ Blocked — use Vercel serverless `/api/status/azure` |
| **Authenticated API** | Azure Service Health via ARM API (Azure AD required) |

> **Update (2026-07-29):** feed URL switched from
> `https://azurestatuscdn.azureedge.net/en-us/status/feed/` to
> `https://rssfeed.azure.status.microsoft/en-us/status/feed/`. Confirmed
> both serve the identical response (same body, same Azure Front Door
> backend per the `x-azure-ref`/`request-context` headers) from the same
> origin — this isn't a functional migration, just moving off the generic
> `*.azureedge.net` CDN suffix onto a custom domain on the Azure Status
> brand, ahead of Microsoft's broader retirement of classic `*.azureedge.net`
> CDN infrastructure (Azure CDN from Edgio retired Jan 2025; Azure CDN
> Standard from Microsoft classic retires Sept 30, 2027). CORS is still
> blocked on the new URL too (no `Access-Control-Allow-Origin` header) —
> the Vercel serverless proxy is still required either way. The old CDN URL
> is still live and unchanged as of this date; this was a proactive switch,
> not a reaction to breakage. Also note: this doc's "Data Format: Atom/XML"
> row above is the original kickoff assumption — the feed actually serves
> RSS 2.0 (`<rss><channel><item>`), not Atom (`<feed><entry>`).
> `azureFetcher.ts` already parses both shapes (evidently discovered during
> implementation even though this table was never corrected), so no code
> change was needed here — flagging only so this table stops contradicting
> the actual code.

**⚠️ Critical Limitation — Region + Service Granularity:**

Azure's public status page intentionally covers only three categories of incident: (1) broad impact across multiple services and regions, (2) when the Azure portal itself is inaccessible, or (3) when their standard notification channel is down. The Atom feed provides no structured per-region or per-service breakdown — each entry is free-text narrative. This means:

- **True service-level and region-level granularity is not available without authentication**
- The best available from the public feed: parse each Atom `<entry>` title/summary for service names and region names using string matching/regex
- Azure's card in the UI must display a disclaimer explaining this coverage gap

> **Update (2026-07-23):** the structural limitation above is still true — Azure's
> feed only ever reports what Microsoft chooses to publish — but as of this date
> `azureFetcher.ts` no longer leaves `regions: []` for every incident. It groups
> each active incident's parsed `affectedRegions`/`affectedServices` into a real
> region → service map and renders it through the same `<RegionTable />` matrix
> AWS/GCP/OCI use, with a canonical top-10 critical-service list
> (`azureServices.ts`) and a "Multiple Services *" catch-all for anything outside
> it. See `README.md`'s Alerts & Admin section for the as-built details —
> the "UI Treatment for Azure" bullets below describe the original kickoff plan,
> which predates this and no longer matches exactly (there's no "Limited Data"
> badge; the coverage note is a plain info banner).

**Serverless function behavior (`/api/status/azure.ts`):**
1. Fetch Atom feed
2. Parse XML, extract all `<entry>` elements
3. For each entry: extract title, published, updated, summary
4. Attempt to parse affected services/regions from free-text using regex patterns
5. Set overall status: 0 entries → `operational`; entries present → parse severity from text
6. Return normalized JSON with explicit `coverageNote` field set

**UI Treatment for Azure:**
- Show overall status indicator
- List active incident entries with their full narrative text
- Display a persistent info banner inside the Azure panel: *"Azure's public status page reports only major widespread incidents. For account-specific or service-specific health, see Azure Service Health in the Azure portal."*
- The `<RegionTable />` component renders with a "Limited Data" badge for Azure

---

### 3.3 GCP — Google Cloud Platform

| Attribute | Detail |
|---|---|
| **Public Dashboard** | `https://status.cloud.google.com/` |
| **Data Format** | JSON (structured, stable schema) |
| **Incidents JSON URL** | `https://status.cloud.google.com/incidents.json` |
| **Atom Feed** | `https://status.cloud.google.com/feed.atom` |
| **Auth Required** | No |
| **CORS from Browser** | ✅ Confirmed — fetch directly from the React client |

**Why GCP is the best data source for region + service granularity:**
The structured JSON includes `updates[].affected_locations[]` with machine-readable location IDs, and `affected_products[]` with product IDs. This maps cleanly to the service × region matrix view without any text parsing.

**JSON Schema (key stable fields):**
```typescript
// Each item in incidents.json
{
  "id": string,
  "number": number,
  "begin": string,           // ISO 8601 start time
  "end": string | null,      // null = ACTIVE incident
  "severity": "low" | "medium" | "high",
  "external_desc": string,   // Human-readable title
  "affected_products": [
    { "title": string, "id": string }
  ],
  "updates": [
    {
      "created": string,
      "modified": string,
      "text": string,
      "status": "SERVICE_DISRUPTION" | "SERVICE_INFORMATION" | "AVAILABLE",
      "affected_locations": [
        { "title": string, "id": string }   // e.g. "us-east1", "europe-west1"
      ]
    }
  ]
}
```

**Active incident detection:** `"end": null`

**Client-side fetch (`src/fetchers/gcpFetcher.ts`):**
1. Fetch `https://status.cloud.google.com/incidents.json`
2. Filter for `end === null` (active incidents)
3. Derive overall status from worst severity across active incidents
4. Map `affected_locations[]` to `RegionStatus[]`
5. Map `affected_products[]` to `ServiceStatus[]`

---

### 3.4 OCI — Oracle Cloud Infrastructure

| Attribute | Detail |
|---|---|
| **Public Dashboard** | `https://ocistatus.oraclecloud.com/` |
| **Data Format** | JSON (structured) |
| **JSON Status URL** | `https://ocistatus.oraclecloud.com/api/v2/status.json` |
| **RSS URL** | `https://ocistatus.oraclecloud.com/api/v2/incident-summary.rss` |
| **Gov Regions** | `https://gov.ocistatus.com/` (separate endpoint — out of scope v1) |
| **Auth Required** | No |
| **CORS from Browser** | ✅ Confirmed — fetch directly from the React client |

**Why OCI is ideal for region + service granularity:**
OCI's JSON is explicitly structured as `regionHealthReports[]` containing `serviceHealthReports[]`. This is the most directly usable format of all four providers for a region × service matrix — no parsing or inference needed.

**JSON Schema (key fields):**
```typescript
{
  "realm": "OC1",
  "regionHealthReports": [
    {
      "regionId": string,
      "regionName": "US East (Ashburn)",
      "regionCanonicalName": "us-ashburn-1",
      "geographicAreaName": "North America",
      "serviceHealthReports": [
        {
          "serviceId": string,
          "serviceName": "Compute",
          "serviceCanonicalName": "compute",
          "serviceCategoryName": "Cloud Services",
          "serviceStatus": "NormalPerformance" | "DegradedPerformance" | "PartialOutage" | "MajorOutage",
          "incidents": [ ... ]
        }
      ]
    }
  ]
}
```

**OCI Status Mapping:**

| OCI `serviceStatus` | Normalized Status |
|---|---|
| `NormalPerformance` | `operational` |
| `DegradedPerformance` | `degraded` |
| `PartialOutage` | `degraded` |
| `MajorOutage` | `outage` |

---

## 4. CSP Source URL Quick Reference

| Provider | Dashboard | Primary Data URL | Format | Auth? | CORS? |
|---|---|---|---|---|---|
| AWS | `https://status.aws.amazon.com/` | `https://status.aws.amazon.com/rss/all.rss` | RSS/XML | No | ✅ Direct (confirmed) |
| Azure | `https://azure.status.microsoft/` | `https://rssfeed.azure.status.microsoft/en-us/status/feed/` | RSS/XML | No | ❌ Proxy required |
| GCP | `https://status.cloud.google.com/` | `https://status.cloud.google.com/incidents.json` | JSON | No | ✅ Direct (confirmed) |
| OCI | `https://ocistatus.oraclecloud.com/` | `https://ocistatus.oraclecloud.com/api/v2/status.json` | JSON | No | ✅ Direct (confirmed) |

---

## 5. Unified Data Schema (TypeScript)

```typescript
// Shared between src/types/status.ts AND api/_lib/types.ts

export type StatusLevel = "operational" | "degraded" | "outage" | "unknown";
export type Provider = "aws" | "azure" | "gcp" | "oci";

export interface ServiceStatus {
  serviceId: string;
  serviceName: string;
  status: StatusLevel;
  incidents: string[];             // Active incident IDs affecting this service
}

export interface RegionStatus {
  regionId: string;                // e.g. "us-east-1", "us-ashburn-1", "us-east1"
  regionName: string;              // e.g. "US East (N. Virginia)"
  geographicArea: string;          // e.g. "North America"
  overallStatus: StatusLevel;      // Worst status across all services in this region
  services: ServiceStatus[];
}

export interface Incident {
  id: string;
  title: string;
  status: "investigating" | "identified" | "monitoring" | "resolved" | "unknown";
  severity: "low" | "medium" | "high";
  startTime: string;               // ISO 8601
  endTime: string | null;          // null = still active
  affectedServices: string[];      // Service names
  affectedRegions: string[];       // Region IDs
  detailUrl: string;
  latestUpdate: string;            // Most recent status message text
  updatedAt: string;               // ISO 8601
}

export interface ProviderStatus {
  provider: Provider;
  displayName: string;
  overallStatus: StatusLevel;
  regions: RegionStatus[];
  activeIncidents: Incident[];
  sourceUrl: string;
  dataFetchedAt: string;           // ISO 8601 — when data was retrieved
  coverageNote?: string;           // Used for Azure disclaimer, AWS scope note
  fetchError?: string;             // Set if fetch partially or fully failed
}

export interface DashboardStatus {
  providers: ProviderStatus[];
  lastRefreshedAt: string;         // ISO 8601
}
```

---

## 6. UI Layout and Component Behavior

### Page Structure

```
┌─────────────────────────────────────────────────────────────┐
│ CSP Status Hub                      Last refreshed: 14:32   │
│                        [Refresh Now]  Auto-refresh: 45s...  │
├──────────┬──────────┬──────────┬───────────────────────────┤
│  AWS     │  Azure   │  GCP     │  OCI                      │
│  🟢 OK   │  🟡 Deg  │  🟢 OK   │  🔴 Outage               │
│  0 inc   │  1 inc   │  0 inc   │  2 inc                    │
│  [note]  │  [note]  │          │                           │
├──────────┴──────────┴──────────┴───────────────────────────┤
│  [Expanded: OCI]                                            │
│  ┌──────────────────────────────────────────────────────┐  │
│  │ OCI — Region × Service Status Matrix                 │  │
│  │          Compute  Networking  Storage  Database      │  │
│  │ Ashburn  🔴        🟢          🟢       🟡           │  │
│  │ Phoenix  🟢        🟢          🟢       🟢           │  │
│  │ Frankfurt🟢        🟡          🟢       🟢           │  │
│  └──────────────────────────────────────────────────────┘  │
│                                                             │
│  ACTIVE INCIDENTS                                           │
│  🔴 OCI — Compute Outage — US East (Ashburn)               │
│     Since 13:55 UTC · High · [View on OCI Status →]        │
│  🟡 Azure — Multiple Services — Widespread                  │
│     Since 12:10 UTC · Medium · [View on Azure Status →]    │
└─────────────────────────────────────────────────────────────┘
```

### Component Responsibilities

| Component | Props | Behavior |
|---|---|---|
| `<App />` | — | Orchestrates polling, holds `DashboardStatus` state, renders layout |
| `<StatusHeader />` | `lastRefreshedAt`, `onRefresh`, `isRefreshing` | Shows timestamp, countdown, refresh button with 15s cooldown |
| `<ProviderGrid />` | `providers: ProviderStatus[]` | 4-column CSS Grid; renders a `<ProviderPanel />` per provider |
| `<ProviderPanel />` | `provider: ProviderStatus` | Summary card; expands to show `<RegionTable />` on click |
| `<RegionTable />` | `provider: ProviderStatus` | Region-rows × service-columns matrix; cell = `<StatusBadge />` |
| `<IncidentList />` | `providers: ProviderStatus[]` | Aggregates + sorts all `activeIncidents` by severity then recency |
| `<IncidentCard />` | `incident: Incident`, `provider: Provider` | Title, severity, affected services/regions, latest update, link |
| `<StatusBadge />` | `status: StatusLevel`, `size?` | Colored pill: green/yellow/red/gray; supports `sm`, `md`, `lg` |
| `<ErrorState />` | `provider: Provider`, `error: string` | Graceful "Unable to fetch" card — does not block rest of dashboard |

### Key UI Behaviors
- **Auto-refresh:** Poll all four sources every 60 seconds; visible countdown
- **Manual refresh:** Button with 15-second cooldown
- **Error resilience:** One provider failure → `<ErrorState />` for that card only; other three unaffected
- **Expand/collapse:** Each provider panel collapses to summary and expands to full region × service matrix
- **No-incidents state:** Explicit "All systems operational" — never leave an ambiguous empty table
- **AWS + Azure disclaimer:** Persistent coverage note inside each respective panel
- **Stale data indicator:** If last refresh failed, show "Last successful refresh: X min ago" warning

---

## 7. Polling Architecture (`useStatusPolling.ts`)

```typescript
const fetchAll = async (): Promise<DashboardStatus> => {
  const [awsResult, gcpResult, ociResult, azureResult] = await Promise.allSettled([
    fetchAws(),            // Direct browser fetch → status.aws.amazon.com/rss/all.rss
    fetchGcp(),            // Direct browser fetch → status.cloud.google.com
    fetchOci(),            // Direct browser fetch → ocistatus.oraclecloud.com
    fetchFromApi('azure'), // → Vercel /api/status/azure (only provider needing proxy)
  ]);
  // Rejected results → ProviderStatus with fetchError set
  return buildDashboardStatus([awsResult, gcpResult, ociResult, azureResult]);
};
// Poll every 60s via setInterval; clear on unmount
// Immediate fetch on mount; manual refresh with 15s cooldown
```

> **Update (2026-08-06):** the pseudocode above (single `Promise.allSettled` gating
> one `dashboard` state) reflects the original kickoff plan but no longer matches
> `useStatusPolling.ts`. In production, the header rendered instantly but the rest of
> the page — `ProviderGrid`, `StatsBanner`, `IncidentList` — stayed on the loading
> skeleton until *all four* providers had settled, so the slowest provider (and there
> was no fetch timeout anywhere) determined how long the whole page waited. The hook
> now holds a per-provider map (`Record<Provider, ProviderStatus | null>`) instead of
> one atomic `DashboardStatus`; each of the four fetches is wrapped in the new
> `withTimeout()` (`src/utils/withTimeout.ts`, 12s budget) and updates its own slot
> in state the instant it resolves, so `ProviderGrid` can render three real cards
> immediately while a fourth still shows `<ProviderCardSkeleton />`. `Promise.all`
> (not `allSettled`) is still awaited across the four wrapped promises, but only to
> drive whole-cycle bookkeeping (`isRefreshing`, cooldowns, cache save) — not to gate
> any card's render. The one exception: if *all four* time out or fail (e.g. the
> user's network is down), the previous known-good per-provider data is left in
> place rather than replaced with four error cards — same "preserve stale data over
> showing nothing" behavior the original design had, just re-implemented per-provider
> instead of as one all-or-nothing swap.

---

## 8. Vercel Serverless Functions

Only **one** serverless function is needed — Azure is the only provider that cannot be fetched directly from the browser.

### `/api/status/azure.ts`

```typescript
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { XMLParser } from 'fast-xml-parser';

const AZURE_FEED_URL = 'https://rssfeed.azure.status.microsoft/en-us/status/feed/';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const response = await fetch(AZURE_FEED_URL);
  const xml = await response.text();

  const parser = new XMLParser({ ignoreAttributes: false });
  const parsed = parser.parse(xml);
  const entries = [parsed.feed?.entry ?? []].flat(); // normalize single entry to array

  // Build ProviderStatus from Atom entries
  // Each <entry> → extract title, published, summary
  // 0 entries → operational; entries present → parse severity from title text
  // Always set coverageNote: "Azure public status reflects only major widespread incidents..."

  res.setHeader('Cache-Control', 's-maxage=60');
  res.json(normalized);
}
```

### Dependencies

```json
{
  "dependencies": {
    "fast-xml-parser": "^4.4.0",
    "@vercel/node": "^3.0.0"
  }
}
```

> Note: `fast-xml-parser` is also used **client-side** in `src/fetchers/awsFetcher.ts` to parse the AWS RSS feed directly in the browser. It is a pure JS library with no Node.js dependencies and bundles cleanly with Vite.

---

## 9. Known Constraints & Caveats

| Constraint | Detail | Mitigation |
|---|---|---|
| **AWS coverage** | `all.rss` covers only incidents AWS publishes publicly — significant events only | UI disclaimer in AWS panel; link to full dashboard |
| **AWS item deduplication** | Feed emits one `<item>` per update, not per incident | Group by GUID base, keep latest `<pubDate>` per group (see Section 3.1) |
| **AWS global/edge services** | GUIDs for CloudFront, Route 53, IAM, etc. carry no region segment (e.g. `#cloudfront_1784201243`) — found in production 2026-07-16 when a live CloudFront incident rendered as region "unknown" | `parseGuid()` labels these region `"global"` instead of falling through to `unknown`/`unknown` (see Section 3.1) |
| **Azure coverage** | Only major widespread incidents | UI disclaimer; link to full dashboard |
| **CORS — Azure only** | Azure Atom feed blocks direct browser fetches | Handled by single Vercel serverless function |
| **Azure region/service data now built from the feed's own `<category>`/title parsing** (2026-07-23) | The Section 3.2 "no structured per-region or per-service breakdown" limitation was true of the raw feed, but `azureFetcher.ts` now groups each active incident's parsed `affectedRegions` × `affectedServices` into a real region → service map — the same shape AWS/GCP/OCI already produce, rather than always returning `regions: []` | `RegionTable.tsx` gained `buildAzureServiceList()` (top-10 always shown from `AZURE_CRITICAL_SERVICES`, extras collapsed into "Multiple Services *"), matching `buildGcpServiceList()`/`buildOciServiceList()`. `IncidentTable.tsx` — the old ad hoc per-incident list this replaced — was deleted as dead code. See `README.md`'s Alerts & Admin section |
| **Azure feed `<link>` points at an internal backend host, not the public domain** (found 2026-07-23) | Each RSS/Atom entry's `<link>` is a raw backend App Service hostname (e.g. `azurestatusprodeus.azurewebsites.net`), not `azure.status.microsoft` — and it's the same generic root URL on every entry, not an incident-specific deep link | `entryToIncident()` ignores the feed's `<link>` and always sets `detailUrl` to the canonical `azure.status.microsoft` dashboard URL |
| **AWS XML in browser** | `fast-xml-parser` must run client-side to parse RSS | Pure JS lib — bundles cleanly with Vite, no issues |
| **Vercel cold starts** | First Azure call after inactivity may add 1–2s | Loading indicator in UI; other three providers unaffected |
| **Vercel free tier** | 100k fn invocations/month — only Azure calls count now | Even more headroom than before |
| **Stale data** | 60s poll cycle; AWS TTL is 5min — status may lag | Show `dataFetchedAt` timestamp in UI |
| **OCI gov regions** | `gov.ocistatus.com` is a separate endpoint | Out of scope v1 |
| **OCI `status.json` alone has no incident-level data** | `api/v2/status.json` is a bare `{indicator, description}` page summary, not the `regionHealthReports[]` schema shown above (that schema was never actually implemented against a real endpoint) | `ociFetcher.ts` now also reads `api/v2/incident-summary.rss` (this section's own RSS URL, above) — one stable-guid `<item>` per incident, no dedup needed, status keyword maps directly to `Incident['status']` — for real region/service/incident detail. `status.json` is kept only as the `overallStatus` source and as a safety net (a synthetic `oci-current-incident` id still fires if the two sources disagree). See `README.md`'s Alerts & Admin section |
| **OCI region ids are display names, not canonical slugs** | `incident-summary.rss` gives human region names (`"US East (Ashburn)"`), not a slug like AWS's `us-east-1` | `regionId` uses the raw display name as-is rather than a hand-built name→slug table that would need per-region verification and upkeep |
| **GCP `end` field omitted** | `incidents.json` omits `end` entirely for ongoing incidents instead of setting it `null` | Treat `end == null` (loose) rather than `end !== null` (strict) — see `isIncidentOpen()` in `gcpFetcher.ts` |
| **GCP `uri` is relative** | `incidents.json`'s `uri` field is a path like `incidents/{id}`, not an absolute URL | Prefix with `https://status.cloud.google.com/` — see `buildGcpDetailUrl()` in `gcpFetcher.ts` |
| **GCP `affected_products[].id` is opaque but stable** | Each product ID is an opaque doc-style hash (e.g. `BSGtCUnz6ZmyajsjgTKv` for VPC), not a human-readable slug like AWS's — but it IS permanent. Verified via `https://status.cloud.google.com/products.json` (the full 207-product catalog): all IDs seen across sampled incidents matched the catalog exactly | Match canonical top-10 services by hardcoded `productId` (sourced from `products.json`) with title-keyword as fallback — see `GCP_CRITICAL_SERVICES` in `gcpServices.ts` and `buildGcpServiceList()` in `RegionTable.tsx`. Run `npm run verify:gcp` to re-validate all 10 `productId`s against the live catalog at any time |
| **No fetcher had a request timeout** (found 2026-08-06 — user noticed the header drew instantly but the rest of the page lagged behind it) | None of the four fetchers or `api/status/azure.ts` used `AbortController`/a timeout, and `useStatusPolling.ts` gated the entire page on `Promise.allSettled` across all four — so the slowest (or a genuinely hung) provider blocked every card, not just its own | `useStatusPolling.ts` now updates each provider's own state slot as soon as its fetch resolves (see Section 7's 2026-08-06 update), and wraps each fetch in `withTimeout()` (`src/utils/withTimeout.ts`, 12s) so a hung provider surfaces as an error card within a bounded time instead of stalling indefinitely |
| **GCP `latestUpdate` only reflected the boilerplate Summary section** (found 2026-09-01 — user reported the dashboard still showing the "initial outage" text after GCP had posted newer updates showing recovery progress) | Each incident update's `text` packs multiple `**Header**` sections (Summary, Description, Customer Symptoms, Workaround). Summary is a near-static restatement of the incident title that stays word-for-word identical across every update GCP posts for a given incident, while the actual evolving narrative (mitigation progress, recovery status) lives in Description — `extractGcpSummary()` was extracting Summary only, so the incident card never visibly changed. This had a second-order effect: `check-status.ts`'s `hashIncidentContent()` hashes `latestUpdate` (among other fields) to decide whether to re-trigger the AI Insight brief, so a GCP incident's brief went stale in lockstep with the card | `extractGcpSummary()` (`src/fetchers/gcpFetcher.ts`) now joins Summary + Description. Verified against a live incident (3 successive updates, identical Summary text, differing Description) that the combined string now differs update to update |
| **A long-open tab can keep running a stale JS bundle after a deploy ships a fix** (found 2026-09-01, immediately after the GCP fix above — user's already-open tab kept showing pre-fix behavior even though it was genuinely re-fetching fresh JSON every 60s) | This is a static SPA with no service worker; the 60s poll cycle only re-fetches provider JSON and re-renders with whatever JS is already loaded in memory — a new deploy's fixed code never reaches a tab that hasn't reloaded | `vite.config.ts` emits `dist/version.json` from the same `buildDate` baked into the bundle as `__BUILD_DATE__`. The new `useVersionCheck()` hook (`src/hooks/useVersionCheck.ts`) polls that file every 5 minutes and on tab-visibility change; `App.tsx` shows a "new version available" banner with a Reload button when it no longer matches — see `README.md`'s Roadmap for the full writeup |
| **Bedrock "model access" can show fully authorized and still fail at invoke time — AWS Marketplace IAM gap** (found 2026-09-06 — a manual re-run of an active incident failed right after switching `BEDROCK_MODEL_ID` to Claude Sonnet 5 in production) | Every account-level Bedrock signal (`GetFoundationModelAvailability`, the retired Model Access console page's new auto-enable note, the already-submitted Anthropic use-case form) reported Sonnet 5 as authorized, but the first live `Converse` call under `csp-status-hub-bedrock-role` still failed with `AccessDeniedException`. Root cause: Anthropic models are AWS Marketplace products, and Bedrock auto-subscribes an account to a model on that identity's *first* invocation of it — this role's inline policy (`invoke-claude-sonnet-5`) granted only `bedrock:InvokeModel`, none of `aws-marketplace:Subscribe`/`Unsubscribe`/`ViewSubscriptions`, so the auto-subscription had no permission to complete. Sonnet 4.5 kept working because it had already been subscribed under the account before the role's policy was scoped this tightly | `BEDROCK_MODEL_ID` reverted to the known-good `us.anthropic.claude-sonnet-4-5-20250929-v1:0` (since moved up to `us.anthropic.claude-sonnet-4-6`, the current production model as of 2026-09-29, while Sonnet 5/5.5 access is worked through with AWS support). The real fix (adding the three `aws-marketplace:*` actions to this role, ideally via a correctly-scoped shared module rather than another hand-rolled inline policy) is tracked in the separate `bedrock-model-governance` project (`~/Documents/my-projects/bedrock-model-governance`, see its `docs/DESIGN.md` § Motivating Incident) — don't re-attempt switching to Sonnet 5 or any other newly-approved model here until that role's policy is updated |
| **AI briefs drifted in format run to run** (found 2026-09-29 — user reported markdown tables, `*italic*`, and `` `code` `` showing as raw text in the AI Insight panel and PDF) | The model wrote each brief as free-form markdown, so urgency appeared as "(Highest Urgency)", "[Immediate]", emoji dots, or a table depending on the run, plus a repeated incident header — none of it consistently renderable or color-codable | `emit_incident_brief` now asks for structured fields with urgency/stance/likelihood as JSON Schema enums; `parseStructuredBriefs()` (`src/utils/structuredBrief.ts`) validates it, and `StructuredBrief.tsx` / `BriefDocument.ts` render it. Older rows still render via the markdown path. See `README.md`'s **Structured briefs** section |
| **react-pdf `lineHeight` without an explicit `fontSize` roughly doubles line spacing** (found 2026-09-29 while building the structured PDF) | A unitless `lineHeight` on a style that inherits the page's 10pt font is scaled off react-pdf's own default font size instead, so wrapped lines and table cells came out double-spaced | Every `BriefDocument.ts` style that sets `lineHeight` also sets `fontSize` explicitly. Also disabled react-pdf's default mid-word hyphenation (`Font.registerHyphenationCallback`) |
| **Some Azure entries name the region only in the description** (found 2026-09-29 — a Cognitive Services incident showed no region on its card or in its PDF) | That entry's only `<category>` was the service ("Cognitive Services") and its title had no region; "Sweden Central" appeared only in `<description>` | `azureFetcher.ts`'s `findRegionsInText()` scans the description for known region names (longest first, skipping "Global"/"Multiple Regions") when categories and title yield none. The incident **id** fingerprint deliberately still uses only category/title regions — changing an in-flight incident's id reads as resolved + new in `check-status.ts` and would re-email subscribers |
| **A new AI brief can take ~5 minutes to appear after generation** (observed 2026-09-29 right after deploying structured briefs) | `/api/analysis/latest`'s pointer mode is edge-cached `s-maxage=300, stale-while-revalidate=120`, so the dashboard keeps showing the previous brief until that expires | Expected behavior, not a bug. To check a fresh run immediately, query `?id=<row id>` directly (content mode), or wait out the cache before judging the dashboard |
| **Resolved Azure incidents vanished from the dashboard immediately** (found 2026-09-29 — the Sweden Central Cognitive Services incident disappeared the moment it cleared, while AWS/GCP/OCI keep resolved incidents under "Recently resolved" for 24h) | Azure's feed has no resolved state — it just drops the entry, so there was nothing left to render | `check-status.ts` saves each vanished Azure incident's last snapshot to Redis `resolved:azure` (`api/_lib/resolvedIncidents.ts`) with `endTime` = detection time; `api/status/azure.ts` merges them back (live feed entries win on id collision) and prunes past 24h. Renames are excluded, same as emails. Redis read failures fail open (no resolved section, live status unaffected) |
| **An edited Azure incident can send a false "resolved" + "new incident" email pair** (found 2026-09-29 — subscribers got a "new" email at 13:42 UTC, then a "resolved" and a second "new" for the same Sweden Central incident at 14:57) | Azure's feed has no stable incident id, so `azureFetcher.ts` fingerprints each entry's `<category>` tags (or title). Microsoft retitled the live incident and changed its category from the original to "Cognitive Services" mid-incident, so the derived id changed; `check-status.ts` read the vanished id as resolved and the new one as a new incident | `check-status.ts` now runs `matchRenamedIncidents()` (`api/_lib/incidentRenames.ts`): a vanished id and a new id from the same provider in the same poll with the same `startTime` (the provider's impact-start time, e.g. Azure's `pubDate`) are treated as one renamed incident — no emails, a `rename:` log line with both titles, and a `content_changed` AI brief re-run under the new id. Ambiguous matches (two incidents sharing a start time on either side) fall through to normal new/resolved handling. Verified by replaying the 13:42 → 14:57 sequence through the real handler with mocked Redis/DB/email/fetchers |
| **Resolved incidents disappeared after 24h; provider feeds keep no history** (2026-10-01 — added a 90-day "Past incidents" section) | Each fetcher's "Recently resolved" list is a 24h window over the provider's own feed, and the feeds themselves retain very little (GCP `incidents.json` held 6 incidents total) | `check-status.ts` upserts each resolved incident into Postgres `incident_history` (migration 008, `api/_lib/incidentHistory.ts`) only on ticks where something resolved — never per tick, which is what previously blew Neon's CU-hr cap. `GET /api/incidents/history` (1h edge cache) serves 24h–90d, each item with its latest AI brief id; `cleanup.ts` purges past 90 days. Incidents that open and resolve within one 5-min tick are not captured. See `README.md`'s **Past incidents** section |
| **Vercel BotID blocked real sign-ups from Zscaler-managed corporate laptops** (found 2026-10-01 — user's work computer got a 403 "Request blocked" on `POST /api/subscribe` three times; no other 403s in 14 days) | Zscaler-style proxies block or rewrite BotID's browser challenge, so `checkBotId()` reports a bot. That network is most of this dashboard's audience | BotID removed (client init, `vercel.json` challenge rewrites, package). Replaced by `api/_lib/signupLimits.ts`: hidden honeypot field, max 3 sign-ups per email per 24h, max 30 per UTC day overall (inside Resend Free's 100/day, which alerts share), fail-open on Redis errors. Deliberately no per-IP limit: corporate proxies share a few egress IPs across a whole company |
| **Admin cleanup kept every run of a linked incident** (found 2026-10-01 — user spotted two Run History rows for the same Azure incident both badged "Past") | The dashboard only ever links an incident's *newest complete* run (`/api/analysis/latest` pointer and `/api/incidents/history`'s `briefId`), but the first version of the linked/unlinked check worked per incident, so superseded runs and failures were kept too | `api/_lib/runRetention.ts` classifies per run in one SQL CTE, used by both the badges and the delete. Replaced runs get a **2h grace** because the history endpoint edge-caches `briefId` for 1h. Failed runs are kept until a later run succeeds or they pass 30 days. First production dry run: 31 of 39 runs (46 PDFs) removable |
| **`@vercel/node` pins vulnerable transitive dependencies, even at its latest version** (found 2026-10-01 during the Snyk pass) | `@vercel/node@17` still pins `undici@5.28.4` and, through `@vercel/static-config`, `ajv@8.6.3` (and so `uri-js`); its `tsx` brings old `esbuild` and it also carries `path-to-regexp@6.1.0`. Upgrading the package doesn't help | `package.json` `overrides` force fixed versions under `@vercel/node` and `@vercel/static-config`, plus `tsx`. This is safe because `api/` only does `import type` from `@vercel/node`, so none of its code runs. When adding an override for an already-installed nested package, also delete its stale `package-lock.json` entry or npm leaves it "invalid". **Update 2026-11-04:** `@vercel/node` has been removed entirely. Its type aliases now live in `api/_lib/vercel.ts`, and the overrides for its dependencies were dropped with it. Vercel's runtime adds the request/response helpers without the package, so add it back only for its types, never as a runtime requirement |
| **Snyk reported fixed vulnerabilities from a stale local `vercel build`** (found 2026-10-01 — `undici@6.28.0` via `@vercel/blob` kept appearing after the real tree was on 6.29.0) | `.vercel/output/functions/*.func/` bundles a frozen copy of each function's `node_modules`. It's gitignored and never deployed, but IDE/workspace scans read it | `.snyk` excludes `.vercel/**`. If a scan shows something odd, check for leftover `.vercel/output` first; it can be deleted (keep `.vercel/project.json`). Four findings with no fixed release anywhere (`uri-js` via ESLint 10's own `ajv@6`, `braces` via `@vercel/node`) are recorded in `.snyk` with reasons and expire 2026-12-31 for re-review |
| **ESLint 10 required `eslint-plugin-react-hooks` 7, whose recommended set adds React Compiler rules** (2026-10-01) | v7's `recommended` config adds about 14 compiler rules (`purity`, `refs`, `set-state-in-effect`, …) on top of the classic two | `eslint.config.js` pins only `rules-of-hooks` (error) and `exhaustive-deps` (warn), matching the old behaviour. Adopting the compiler rules is a separate, deliberate decision |
| **AI brief runs failed when Claude returned a nested object as a JSON string** (found 2026-10-07 — two failed runs on 2026-10-04 for the AWS eu-south-2 packet-loss incident, error "missing required structured fields") | Replaying the stored request against Sonnet 4.6 reproduced it in 1 of 4 calls: `executive` arrived as a JSON-encoded string instead of an object, with complete content and `stopReason: tool_use` (not truncation). `parseStructuredBriefs()` required a real object. The failed rows held only a generic error, so diagnosing it needed a replay | `parseStructuredBriefs()` decodes any object/array field that arrives as a JSON string. `analysisPipeline.ts` retries once on a malformed or missing tool call (`MAX_ATTEMPTS = 2`), sums token usage across attempts, and writes each attempt's `stopReason` and field types into the failed row's `error`. One call takes ~30s, so `api/analysis/run.ts` and `api/admin/analysis-admin.ts` now allow 150s |
| **Snyk Code flags DB-sourced URLs in `href` even behind a validation function, and ignores inline `deepcode ignore` comments in CLI scans** (2026-10-01) | Snyk's analysis doesn't recognise a custom URL check as a sanitiser, and `// deepcode ignore` comments only work in IDE plugins | Admin PDF links now point at `/api/admin/analysis-admin?resource=pdf&kind=…&id=<run id>`, which checks the stored URL server-side (https + `*.public.blob.vercel-storage.com`) and redirects. Database values never reach an `href` |
| **A broken AWS feed response sent a false "resolved" email, then a false "new incident" email** (found 2026-11-04 — subscribers got "resolved" at 11:27:59 UTC and "new incident" at 11:32:59 for the still-active me-central-1 / me-south-1 disruptions) | At 11:27:58 UTC `all.rss` returned HTTP 200 but neither incident was in what the app parsed (most likely an empty or broken body). `fetchAws()` checked only `response.ok`, so a body with no `<item>`s parsed as "all operational". `check-status.ts` then treated both active ids as resolved, and one run later as new. The rename matcher doesn't catch this because the ids vanish and return in different runs | `fetchAws()` now throws when the feed parses to 0 items (`all.rss` always holds months of history), so a bad response counts as a failed fetch and the snapshot stays put. The two false `incident_history` rows were deleted by hand. Requiring an incident to be missing for 2 runs before calling it resolved (all providers) was considered and deferred |
| **Production deployments stuck in "Running Checks" forever** (found 2026-11-09 while testing the new `ci-checks` gate) | Vercel's Deployment Check was set to require `verify`, the job name of the scheduled `verify-gcp`/`verify-ga` workflows, which never run on a push. Vercel registered a `verify` check run on each production deployment that never completed, so nothing was promoted, even after `ci-checks` passed | The only required check is now `ci-checks` (Settings → Build and Deployment → Deployment Checks). `GET /v2/projects/<id>/checks` lists the configured checks and `GET /v2/deployments/<id>/check-runs` shows what a deployment is waiting on (the v1 `/checks` endpoint returns an empty list for GitHub checks). A deployment stuck behind the gate can be shipped with `vercel promote` |
| **Azure edits sent a false "new incident" and a false "resolved" for one ongoing incident, even with rename matching in place** (found 2026-12-13 — subscribers got "new" at 19:02 UTC, another "new" at 19:07 and "resolved" at 19:12 for the Azure Storage multi-region incident) | Microsoft first published the entry with no category tags and `startTime` 18:57:30, then republished it with tags and the real impact start 18:00:00, same title. The new entry appeared a poll before the old one left the feed, so the two overlapped. `matchRenamedIncidents()` only pairs a vanished and a new id in the *same* poll and only on `startTime`, so neither condition held, and the 19:12 resolve also wrote a false `incident_history` row | `incidentRenames.ts`: Azure also pairs on identical title, and `matchOverlappingIncidents()` suppresses the new/resolved email when an id's title matches an incident that is still active. Overlap matching is title-only on purpose — a first version also matched `startTime` and swallowed a genuinely separate incident that began the same minute. Known gap: retitled *and* overlapped is not caught. The false history row was deleted by hand. Check the `rename (overlap-new)` / `rename (overlap-resolved)` log lines in `check-status` to see it firing |

---

## 10. Open Decisions (Remaining)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| 1 | **OCI gov regions** | In scope, Out of scope | Out of scope v1 |
| 2 | **Default expanded provider** | None, First with incidents, AWS | First provider with active incidents |
| 3 | **Dark mode** | Yes, No | Yes (Tailwind `dark:` classes) |
| 4 | **Vercel vs Netlify** | Both support serverless + Vite | Vercel (simpler DX) |

---

## 11. Implementation Phases

### Phase 1 — Foundation (start here)
- [ ] Scaffold Vite + React + TypeScript + Tailwind project
- [ ] Add `vercel.json` config
- [ ] Define shared TypeScript schema (`src/types/status.ts`)
- [ ] Implement `gcpFetcher.ts` — direct browser fetch, normalize to schema
- [ ] Implement `ociFetcher.ts` — direct browser fetch, normalize to schema
- [ ] Implement `awsFetcher.ts` — direct browser fetch of `all.rss`, parse with `fast-xml-parser`, deduplicate items, normalize to schema
- [ ] Build `useStatusPolling.ts` with AWS + GCP + OCI wired in (mock Azure only)
- [ ] Build `<ProviderPanel />`, `<StatusBadge />`, `<StatusHeader />` with live data
- [ ] Verify all three direct-fetch providers end-to-end in browser

### Phase 2 — Azure Serverless + Full Coverage
- [ ] Create `/api/status/azure.ts` — fetch Atom feed, parse XML, normalize
- [ ] Wire Azure into `useStatusPolling.ts` via `fetchFromApi('azure')`
- [ ] Build `<RegionTable />` — region × service matrix
- [ ] Implement `<IncidentList />` + `<IncidentCard />`
- [ ] AWS and Azure disclaimer banners
- [ ] End-to-end test all four providers on Vercel preview deployment

### Phase 3 — Polish + Resilience
- [ ] `<ErrorState />` per-provider failure isolation
- [ ] Skeleton loading states (first load)
- [ ] Auto-refresh countdown indicator
- [ ] Manual refresh with 15s cooldown
- [ ] Dark mode (`dark:` Tailwind variants)
- [ ] Responsive layout (mobile for leadership)
- [ ] `coverageNote` rendered as info banner in AWS + Azure panels

---

## 12. Claude Code Kickoff Prompt

Open Claude Code from the project root directory (`/Users/johxan/Documents/my-projects/csp-status-hub`) and use this starter prompt:

> *"I'm building a cloud provider status dashboard called `csp-status-hub`. Read `claude.md` in this directory — it defines the complete architecture, data sources, unified TypeScript schema, component breakdown, and phased implementation plan.*
>
> *Start with Phase 1. Stack: React + Vite, TypeScript, Tailwind CSS. Azure is the only provider requiring a Vercel serverless function in `/api` — AWS, GCP, and OCI are all fetched directly from the browser (CORS confirmed).*
>
> *Begin by: (1) scaffolding the project structure exactly as defined in the claude.md folder layout, (2) implementing the shared TypeScript types in `src/types/status.ts`, (3) implementing `gcpFetcher.ts` using the `incidents.json` endpoint and schema in Section 3.3, (4) implementing `ociFetcher.ts` using the `status.json` endpoint and schema in Section 3.4, (5) implementing `awsFetcher.ts` using the `all.rss` endpoint with the GUID parsing and item deduplication logic defined in Section 3.1. All three use direct browser fetch — no proxy needed."*

---

*Maintained by: John Xanthopoulos*  
*Next review: After Phase 1 completion*
