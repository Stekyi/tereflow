import type {
  BlueOceanVisibility,
  DiscoveryResult,
  DominanceCandidate,
  RunProgress,
  BusinessCard,
  BusinessCardInput,
  ConversationSummary,
  CountryDashboard,
  CountrySummary,
  Entity,
  EntityInput,
  EntityWithSources,
  ExploreOpportunity,
  ExportCategory,
  FeedbackInput,
  FeedbackKind,
  FeedItem,
  MarketHsCode,
  MarketProducts,
  Message,
  Plan,
  ProductBreakdown,
  ProductCard,
  ProductDetail,
  ProductInsight,
  ProductSummary,
  Playbook,
  PlaybookSummary,
  Rating,
  ResolvedClassification,
  SessionUser,
  Subscription,
  SubscriptionKind,
} from '../../shared/types';
import type { Severity, ValidationReport } from '../../shared/csv/validate';
import type { DatasetCode } from '../../shared/csv/schema';
import type { TradeSandboxResponse } from '../../shared/trade-sandbox';
import type { CountryCoverage } from '../../shared/coverage';
import type { AgentReply, AgentSettings, AgentState, AgentStats, AgentStatus } from './agent-types';
import type { IntelAdminIcio, IntelGravity, IntelIo, IntelListRow, IntelMapping, IntelRegion, ProductIntel } from './intel-types';
import type { CreditAdminOverview, CreditCountry, CreditCountryRow, CreditHistory, CreditQueueFile } from './credit-types';

const ADMIN_TOKEN_KEY = 'tf_admin_token';

/**
 * Where the admin bearer lives.
 *
 * sessionStorage, not localStorage: the token dies with the tab instead of
 * persisting on the machine indefinitely. That shortens the window in which a
 * stolen token is useful, and it means a shared or forgotten browser does not
 * keep admin access alive for weeks.
 *
 * It does NOT make the token safe from cross-site scripting. Script running on
 * this origin can still read sessionStorage. The reason it stays in web storage
 * rather than moving to an httpOnly cookie is that the API deliberately accepts
 * this only as an Authorization header and requireAdmin rejects cookies
 * outright, which is what makes the admin surface immune to cross-site request
 * forgery. Moving to a cookie would trade a scripting risk for a forgery risk
 * and would need CSRF tokens added to every admin write to get back to level.
 * The real defence against the scripting risk is the content security policy in
 * worker/index.ts, which does not allow inline or third-party script.
 */
export function getAdminToken(): string {
  const fromSession = sessionStorage.getItem(ADMIN_TOKEN_KEY);
  if (fromSession) return fromSession;

  // Carry over a token saved before this moved, so an admin mid-task is not
  // silently signed out, then drop the long-lived copy.
  const legacy = localStorage.getItem(ADMIN_TOKEN_KEY);
  if (legacy) {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, legacy);
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    return legacy;
  }
  return '';
}

export function setAdminToken(token: string) {
  // Clear both. Without removing the legacy key as well, signing out would
  // leave a working token behind in the place it was meant to leave.
  localStorage.removeItem(ADMIN_TOKEN_KEY);
  if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
  else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');
  if (init.body) headers.set('content-type', 'application/json');
  // The admin bearer is attached for the admin API surface. The feedback inbox
  // (GET and PATCH /api/feedback) is also admin gated on the worker but does not
  // sit under /api/admin, so it is included here. The public POST to submit
  // feedback carries the header only when the owner happens to have a token
  // stored, which the worker ignores, so nothing changes for normal senders.
  //
  // The run routes are the same case: /api/ghana/runs/* is admin gated but does
  // not sit under /api/admin, so without this the Run analysis button sent no
  // credential, got a 401, and the portal signed the admin out on a button it
  // had just offered them.
  if (
    path.startsWith('/api/admin') ||
    path.startsWith('/api/feedback') ||
    path.startsWith('/api/agent') ||
    path.startsWith('/api/ghana/runs')
  ) {
    const token = getAdminToken();
    if (token) headers.set('authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Server returned non-JSON (${res.status})`);
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return body as T;
}

// The manual data endpoints serve CSV templates, markdown readmes, and the
// original uploaded files as plain responses rather than JSON, so they need a
// fetch that keeps the raw body. Both reuse getAdminToken() so there is one
// source of truth for the bearer, not a second token system.
async function adminBlobPlain(path: string): Promise<string> {
  const res = await fetch(path, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Export failed (${res.status})`);
  return res.text();
}

async function adminBlob(path: string): Promise<{ blob: Blob; filename: string }> {
  const headers = new Headers({ accept: '*/*' });
  const token = getAdminToken();
  if (token) headers.set('authorization', `Bearer ${token}`);
  const res = await fetch(path, { headers, credentials: 'same-origin' });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const b: unknown = await res.json();
      if (b && typeof b === 'object' && 'error' in b) msg = String((b as { error: unknown }).error);
    } catch {
      /* body was not JSON, keep the status message */
    }
    throw new Error(msg);
  }
  const disp = res.headers.get('content-disposition') ?? '';
  const match = /filename="?([^"]+)"?/.exec(disp);
  const filename = match ? match[1] : 'download';
  return { blob: await res.blob(), filename };
}

async function adminText(path: string): Promise<string> {
  const headers = new Headers({ accept: 'text/plain, text/markdown, */*' });
  const token = getAdminToken();
  if (token) headers.set('authorization', `Bearer ${token}`);
  const res = await fetch(path, { headers, credentials: 'same-origin' });
  const text = await res.text();
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const b: unknown = JSON.parse(text);
      if (b && typeof b === 'object' && 'error' in b) msg = String((b as { error: unknown }).error);
    } catch {
      /* body was not JSON, keep the status message */
    }
    throw new Error(msg);
  }
  return text;
}

// --- Manual data upload types -----------------------------------------------
// Shapes mirror worker/routes/admin.ts exactly. ValidationReport, Issue and
// Severity come from shared/csv, DatasetCode from shared/csv/schema, so nothing
// here restates a type the backend already owns.

export type ManualImportMode = 'append_period' | 'replace_period';
export interface InboxFile { name: string; bytes: number; uploaded: string }

export interface ManualDatasetDef {
  code: DatasetCode;
  name: string;
  description: string | null;
  target: string;
  refresh_hint: string | null;
  sort_order: number;
}

export interface ManualIndicatorDef {
  code: string;
  name: string;
  category: string | null;
  unit: string | null;
  min_value: number | null;
  max_value: number | null;
  description: string | null;
}

export interface ManualSectorDef {
  code: string;
  name: string;
  sort_order: number;
}

export interface ManualDatasetsResponse {
  datasets: ManualDatasetDef[];
  indicators: ManualIndicatorDef[];
  sectors: ManualSectorDef[];
}

export interface ManualLastUpload {
  id: string;
  filename: string;
  uploaded_at: string;
  import_status: string;
  imported_at: string | null;
  rows_written: number;
}

export interface ManualStatusRow {
  dataset: DatasetCode;
  name: string;
  target: string;
  refresh_hint: string | null;
  row_count: number;
  latest_year: number | null;
  loaded: boolean;
  last_upload: ManualLastUpload | null;
}

export interface ManualStatusResponse {
  entity: { slug: string; name: string };
  status: ManualStatusRow[];
}

export interface ManualUploadRow {
  id: string;
  dataset_code: DatasetCode;
  filename: string;
  period: string | null;
  source_name: string | null;
  uploaded_at: string;
  validation_status: string;
  import_status: string;
  import_mode: string;
  row_count: number;
  valid_rows: number;
  error_count: number;
  warning_count: number;
  notice_count: number;
  rows_written: number;
  rows_replaced: number;
  imported_at: string | null;
  reverted_at: string | null;
  note: string | null;
}

export interface ManualUploadsResponse {
  entity: { slug: string; name: string };
  uploads: ManualUploadRow[];
}

export interface ManualIssueRow {
  severity: Severity;
  row_number: number | null;
  column_name: string | null;
  code: string;
  message: string;
  raw_value: string | null;
}

export interface ManualUploadDetail {
  upload: ManualUploadRow;
  issues: ManualIssueRow[];
}

export interface ManualValidateResponse {
  report: ValidationReport;
}

export interface ManualStageResponse {
  id: string;
  report: ValidationReport;
}

export interface ManualConfirmResult {
  id: string;
  rows_written: number;
  rows_replaced: number;
  held_back_no_usd: number;
}

export interface ManualRevertResult {
  id: string;
  rows_removed: number;
}

export interface ManualMetric {
  value: number | null;
  unit: string | null;
  year: number | null;
  method: string;
  basedOn: string[];
  missing: string[];
  confidence: 'high' | 'medium' | 'low' | 'none';
  notes: string[];
}

export interface ManualSectorOpportunity {
  sector_code: string;
  sector_name: string | null;
  year: number;
  score: number | null;
  band: string;
  reasons: string[];
  basedOn: string[];
  missing: string[];
}

export interface ManualAnalysisPayload {
  entity: string;
  generated_at: string;
  consumer_market: ManualMetric;
  income_opportunity: ManualMetric;
  labour_availability: ManualMetric;
  infrastructure_readiness: ManualMetric;
  macro_stability: ManualMetric;
  investment_risk: ManualMetric;
  data_confidence: ManualMetric;
  sector_opportunities: ManualSectorOpportunity[];
  trade_summary: {
    present: boolean;
    top_export: string | null;
    top_import: string | null;
    latest_year: number | null;
  };
  missing_data_warnings: string[];
  freshness: {
    latest_indicator_year: number | null;
    latest_sector_year: number | null;
    reference_year: number;
    indicator_age_years: number | null;
    sector_age_years: number | null;
    note: string;
  };
}

export interface ManualAnalyseResult {
  entity: { slug: string; name: string };
  run_id: string;
  kinds_written: string[];
  manual: ManualAnalysisPayload;
}

export interface HomeStats {
  countries: number;
  countries_active: number;
  orgs: number;
  regional: number;
  sources: number;
  facts: number;
  last_run: string | null;
}

// Portal read-side shapes. These mirror worker/routes/portal.ts one to one.
// Kept here so the sections stay typed without re-deriving them each time.
export interface PortalCounts {
  countries: number;
  /** Switched on. This is intent to cover, not evidence of coverage. */
  countries_active: number;
  /** Holding at least one trade row. This is the real coverage number. */
  countries_with_data: number;
  orgs: number;
  regional: number;
  sources: number;
  facts: number;
  signals: number;
  users: number;
  premium_users: number;
  cards: number;
  messages: number;
  ratings: number;
  subscriptions: number;
  playbooks: number;
  feedback_new: number;
}

export interface PortalRun {
  id: string;
  trigger: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  entities_total?: number;
  entities_ok: number;
  entities_failed: number;
  entities_skipped: number;
  facts_written: number | null;
}

export interface PortalOverview {
  counts: PortalCounts;
  last_run: PortalRun | null;
  attention: {
    active_never_run: number;
    stale_over_14_days: number;
    countries_with_errors: { slug: string; name: string; last_error: string }[];
    dead_links: number;
    feedback_new: number;
  };
  link_health: { ok: number; gated: number; dead: number; unknown: number };
}

export interface PortalCountryRow {
  slug: string;
  name: string;
  iso3: string | null;
  continent: string | null;
  is_active: number;
  coverage_score: number | null;
  last_ingest_at: string | null;
  last_checked_at: string | null;
  last_error: string | null;
  signals: number;
  facts: number;
}

export interface PortalPayment {
  id: string;
  plan: string;
  amount_minor: number;
  currency: string;
  reference: string;
  status: 'pending' | 'claimed' | 'confirmed' | 'rejected';
  payer_note: string | null;
  created_at: string;
  decided_at: string | null;
  period_end: string | null;
  user_email: string | null;
  user_name: string | null;
}

export interface WisePayment {
  provider: 'wise';
  payment: { id: string; plan: string; amount_minor: number; currency: string; reference: string; status: string; payer_note: string | null; created_at: string; period_end: string | null } | null;
  details: { holder: string; bank: string; account: string; routing: string; note: string } | null;
}

export interface PortalUser {
  id: string;
  email: string;
  full_name: string | null;
  country_iso3: string | null;
  role: string;
  tier: string;
  tier_expires_at: string | null;
  email_verified: number;
  created_at: string;
  last_seen_at: string | null;
  cards: number;
  follows: number;
}

export interface PortalCard {
  id: string;
  display_name: string;
  company: string | null;
  headline: string | null;
  country_iso3: string | null;
  is_published: number;
  is_verified: number;
  rating_avg: number | null;
  rating_count: number;
  created_at: string;
  owner_email: string | null;
  owner_name: string | null;
}

export interface PortalRating {
  id: string;
  score: number;
  comment: string | null;
  dealt_in: string | null;
  created_at: string;
  rated_headline: string | null;
  rated_name: string | null;
  rater_name: string | null;
}

export interface PortalBillingEvent {
  id: string;
  kind: string;
  provider: string | null;
  plan: string | null;
  amount_minor: number | null;
  currency: string | null;
  period_end: string | null;
  created_at: string;
  user_email: string | null;
}

export interface PortalSource {
  id: string;
  url: string;
  label: string | null;
  category: string;
  slot: number;
  fmt: string;
  last_status: number | null;
  last_checked_at: string | null;
  tls_warning: number;
  slug: string;
  entity_name: string;
  kind: string;
  is_active: number;
}

export interface PortalPlaybook {
  slug: string;
  title: string;
  sector: string | null;
  country_iso3: string | null;
  hs_code: string | null;
  premium_only: number;
  reading_minutes: number | null;
  published_at: string | null;
  updated_at: string | null;
  body_chars: number | null;
}

export interface PortalSetup {
  config: { key: string; set: boolean; why: string; required: boolean }[];
  db: { facts?: number; results?: number; migrations?: number };
  notes: string[];
}

export interface PortalSetting {
  code: string;
  name: string;
  description: string | null;
  value: string;
  default_value: string;
  kind: string;
  category: string;
  updated_at: string | null;
  /** True when somebody has moved this off what the code shipped with. */
  changed: boolean;
}

export interface PortalConfig {
  settings: PortalSetting[];
  categories: string[];
  note: string;
}

export type SourceHealth = 'ok' | 'gated' | 'dead' | 'unknown';


/** One scored opportunity, as the backend computes and stores it. */
export interface TradeOpportunity {
  product_code: string;
  product_name: string;
  classification: string;
  trade_flow: string;
  latest_year: number;
  years_available: number;
  latest_import_value: number;
  latest_import_volume: number | null;
  unit_value_usd_per_kg: number | null;
  yoy_value_pct: number | null;
  three_year_cagr: number | null;
  five_year_cagr: number | null;
  trend: string;
  top_partner: string | null;
  top_partner_share_pct: number | null;
  supplier_concentration_hhi: number | null;
  partner_count: number;
  partner_shares: Array<{ partner: string; iso3: string | null; value_usd: number; share_pct: number }>;
  opportunity_score: number;
  score_breakdown: Record<string, number> | null;
  signal_type: string;
  /** Kept separate from the score on purpose: a high score on thin evidence
   *  is a real thing and the reader should see both numbers. */
  confidence: 'high' | 'medium' | 'low';
  confidence_reasons: string[];
  explanation: string;
  evidence: string[];
  data_limitations: string[];
  is_excluded: boolean;
  excluded_reason: string | null;
  source: string;
}

export interface OpportunityFeed {
  country: string;
  flow: string;
  source: string;
  source_endpoint: string;
  classification: string;
  last_successful_run: { id: string; completed_at: string; records_processed: number } | null;
  last_attempt: { id: string; status: string; started_at: string; completed_at: string | null; error_message: string | null } | null;
  /** True when the newest attempt failed, so the page can say these are the
   *  last good figures rather than implying they are fresh. */
  serving_stale: boolean;
  count: number;
  opportunities: TradeOpportunity[];
}

export type { TradeNewsPayload, TradeNewsItem } from '../../shared/trade-news';
import type { TradeNewsPayload } from '../../shared/trade-news';

export interface FinMetric { institution_code?: string; metric_code: string; period: string; value: number; unit: string; currency: string | null; source_note: string; rate_type: string | null }

export const api = {
  stats: () => req<HomeStats>('/api/stats'),
  tradeNews: () => req<TradeNewsPayload>('/api/trade-news'),

  // Ghana opportunities, read from precomputed rows. Opening the page never
  // calls StatBank: the ingest job runs separately and this serves what it
  // stored, which is what keeps the page fast and somebody else's government
  // API unbothered.
  ghanaOpportunities: (params: { flow?: string; limit?: number; includeExcluded?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.flow) qs.set('flow', params.flow);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.includeExcluded) qs.set('include_excluded', 'true');
    const s = qs.toString();
    return req<OpportunityFeed>('/api/ghana/opportunities' + (s ? '?' + s : ''));
  },

  entities: (params: Record<string, string | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    const s = qs.toString();
    return req<{ entities: Entity[]; count: number }>(`/api/entities${s ? `?${s}` : ''}`);
  },

  registry: () => req<{ entities: EntityWithSources[]; count: number }>('/api/registry'),

  dashboard: (slug: string) =>
    req<CountryDashboard & { inactive?: boolean; message?: string }>(`/api/dashboard/${slug}`),

  dashboardSources: (slug: string) =>
    req<{
      official: EntityWithSources['sources'];
      harmonised: string[];
      attempts: { source_ref: string; role: string; status: string; rows_written: number; note: string | null; attempted_at: string }[];
      note: string;
    }>(
      `/api/dashboard/${slug}/sources`,
    ),

  productBreakdown: (slug: string, flow: 'export' | 'import', hsCode: string) =>
    req<ProductBreakdown>(
      `/api/dashboard/${encodeURIComponent(slug)}/products/${flow}/${encodeURIComponent(hsCode)}`,
    ),

  rankings: (metric: 'export' | 'import') =>
    req<{
      metric: string;
      rows: {
        rank: number;
        slug: string;
        name: string;
        iso3: string;
        continent: string;
        year: number | null;
        value_usd: number;
        balance_usd: number;
      }[];
    }>(`/api/rankings?metric=${metric}`),

  opportunities: () =>
    req<{
      opportunities: ExploreOpportunity[];
      count: number;
      coverage?: CountryCoverage[];
      coverage_comparable?: boolean;
      coverage_disclosure?: string | null;
      newest_year?: number | null;
    }>('/api/opportunities'),

  /** Specific product lines across every activated country. The app's front door. */
  products: (
    params: {
      q?: string;
      flow?: 'export' | 'import';
      continent?: string;
      country?: string;
      all?: boolean;
      limit?: number;
      /** Counts within_budget across every match, not just the page shown. */
      budget?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.flow) qs.set('flow', params.flow);
    if (params.continent) qs.set('continent', params.continent);
    if (params.country) qs.set('country', params.country);
    if (params.all) qs.set('all', '1');
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.budget) qs.set('budget', String(params.budget));
    const s = qs.toString();
    return req<{
      products: ProductCard[];
      count: number;
      summary: ProductSummary;
      /** Set when the search was expanded past what the reader typed. */
      note: string | null;
    }>(`/api/products${s ? `?${s}` : ''}`);
  },

  /** One product, everywhere it is traded. Backs the product modal. */
  product: (hs: string) => req<ProductDetail>(`/api/products/${encodeURIComponent(hs)}`),

  /**
   * The precomputed read of one product: prices, ranked buyers and sellers,
   * where demand is growing, and who else is following it.
   *
   * `country` scopes the headline figures to one market without changing the
   * lists, which is what lets the same modal serve a global tap and a tap from
   * inside a country page.
   */
  insight: (hs: string, country?: string, flow?: 'export' | 'import') => {
    const qs = new URLSearchParams();
    if (country) qs.set('country', country);
    if (flow) qs.set('flow', flow);
    const s = qs.toString();
    return req<ProductInsight>(`/api/insight/${encodeURIComponent(hs)}${s ? `?${s}` : ''}`);
  },

  /** Countries index: summary figures only, no product lists. */
  tradeSandbox: (primary: string, partners: string[], all = false) =>
    req<TradeSandboxResponse>('/api/trade/sandbox', {
      method: 'POST',
      body: JSON.stringify({ primary, partners, all }),
    }),

  countries: (params: { continent?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.continent) qs.set('continent', params.continent);
    if (params.q) qs.set('q', params.q);
    const s = qs.toString();
    return req<{ countries: CountrySummary[]; count: number }>(`/api/countries${s ? `?${s}` : ''}`);
  },

  /** Open to signed-out visitors on purpose. See worker/routes/feedback.ts. */
  sendFeedback: (input: FeedbackInput) =>
    req<{ received: true }>('/api/feedback', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  market: {
    hsCodes: (q?: string, includeTraditional?: boolean) => {
      const qs = new URLSearchParams();
      if (q) qs.set('q', q);
      if (includeTraditional) qs.set('all', '1');
      const s = qs.toString();
      // `note` is set when the search went somewhere the reader did not type,
      // so a result like "Vegetable fats and oils, n.e.c." for "shea butter"
      // can say why it is the right answer rather than looking like a wrong one.
      return req<{ codes: MarketHsCode[]; note: string | null }>(
        `/api/market/hs-codes${s ? `?${s}` : ''}`,
      );
    },
    products: (hs: string) =>
      req<MarketProducts>(`/api/market/products?hs=${encodeURIComponent(hs)}`),
  },

  admin: {
    list: (params: Record<string, string | undefined> = {}) => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
      const s = qs.toString();
      return req<{ entities: EntityWithSources[]; count: number }>(
        `/api/admin/entities${s ? `?${s}` : ''}`,
      );
    },
    get: (slug: string) => req<EntityWithSources>(`/api/admin/entities/${slug}`),
    create: (input: EntityInput) =>
      req<EntityWithSources>('/api/admin/entities', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    update: (slug: string, input: EntityInput) =>
      req<EntityWithSources>(`/api/admin/entities/${slug}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    collectorBlob: () => adminBlob('/api/admin/collector/package'),
    pipelineKitBlob: () => adminBlob('/api/admin/toolkit/pipeline'),
    inbox: () =>
      req<{ pending: InboxFile[]; done: InboxFile[] }>('/api/admin/collector/inbox'),
    inboxUpload: async (file: File) => {
      const headers = new Headers({ 'content-type': 'text/csv' });
      const token = getAdminToken();
      if (token) headers.set('authorization', `Bearer ${token}`);
      const res = await fetch(`/api/admin/collector/inbox/${encodeURIComponent(file.name)}`, { method: 'PUT', headers, body: file, credentials: 'same-origin' });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) throw new Error(body.error ?? `Upload failed (${res.status})`);
      return body;
    },
    inboxRemove: (name: string) =>
      req<{ ok: true }>(`/api/admin/collector/inbox/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    setActive: (slug: string, is_active: boolean) =>
      req<{ slug: string; is_active: boolean }>(`/api/admin/entities/${slug}/activation`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active }),
      }),
    /** Who may read this country's blue oceans. Separate from setActive because
     *  activation is about whether we analyse a country at all, and this is
     *  about who is allowed to see one part of the result. */
    setBlueOcean: (slug: string, visibility: BlueOceanVisibility) =>
      req<{ slug: string; blue_ocean_visibility: BlueOceanVisibility }>(
        `/api/admin/entities/${slug}/blue-ocean`,
        { method: 'PATCH', body: JSON.stringify({ visibility }) },
      ),

    /** Read a PXWeb endpoint's metadata and propose a config. Saves nothing. */
    discover: (endpoint: string) =>
      req<DiscoveryResult>('/api/admin/discover', {
        method: 'POST',
        body: JSON.stringify({ endpoint }),
      }),

    /** The confirmed config for a country, or null if never confirmed. */
    getConfig: (slug: string) =>
      req<{
        slug: string;
        endpoint?: string;
        provider_type?: string;
        config: Record<string, unknown> | null;
        discovery?: DiscoveryResult | null;
        confirmed_by?: string | null;
        confirmed_at?: string;
      }>(`/api/admin/entities/${slug}/config`),

    /** Save a corrected config. This is the step a guess must pass through. */
    saveConfig: (
      slug: string,
      body: { endpoint: string; provider_type?: string; config: unknown; discovery?: unknown },
    ) =>
      req<{ slug: string; saved: boolean }>(`/api/admin/entities/${slug}/config`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),

    /** Chapters large enough to be worth asking about excluding. Proposes only. */
    dominance: (slug: string, threshold = 12) =>
      req<{
        slug: string;
        threshold_pct: number;
        candidates: DominanceCandidate[];
        products_considered: number;
      }>(`/api/admin/entities/${slug}/dominance?threshold=${threshold}`),

    /** Legacy queued runner retained for compatibility; local/pipeline.ts is authoritative. */
    requestRun: (country: string, flow: 'import' | 'export') =>
      req<{ run_id: string; status: string; already_pending: boolean; message?: string }>(
        '/api/ghana/runs/request',
        { method: 'POST', body: JSON.stringify({ country, flow }) },
      ),
    agentStatus: (country: string) =>
      req<{
        country: string;
        queued: number;
        agent_last_claimed_at: string | null;
        agent_recently_active: boolean;
      }>(`/api/ghana/runs/agent?country=${country}`),
    runProgress: (runId: string) => req<RunProgress>(`/api/ghana/runs/${runId}`),
    countryRuns: (country: string) =>
      req<{ country: string; runs: RunProgress[] }>(`/api/ghana/runs?country=${country}`),

    bulkActive: (slugs: string[], is_active: boolean) =>
      req<{ updated: number }>('/api/admin/entities/activation/bulk', {
        method: 'POST',
        body: JSON.stringify({ slugs, is_active }),
      }),
    remove: (slug: string) =>
      req<{ deleted: boolean }>(`/api/admin/entities/${slug}`, { method: 'DELETE' }),
    /** Rebuilds subscriber feeds from stored signals. Does not refetch source
     *  data: that runs on the operator's machine via `npm run pipeline`. */
    rebuildFeeds: () =>
      req<{
        run_id: string;
        status: string;
        feed: { subscribers: number; subscriptions: number; items_written: number };
        feedError: string | null;
        note: string;
      }>('/api/admin/runs', { method: 'POST' }),

    feedback: (status?: string) =>
      req<{
        feedback: {
          id: string;
          kind: FeedbackKind;
          message: string;
          path: string | null;
          contact: string | null;
          status: string;
          created_at: string;
          user_name: string | null;
          user_email: string | null;
        }[];
        count: number;
      }>(`/api/feedback${status ? `?status=${status}` : ''}`),

    setFeedbackStatus: (id: string, status: 'new' | 'read' | 'done') =>
      req<{ updated: true }>(`/api/feedback/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
    }),
    runs: () =>
      req<{ runs: Record<string, unknown>[] }>('/api/admin/runs'),
    checkLinks: () =>
      req<{ checked: number; ok: number; gated: number; broken: number }>(
        '/api/admin/sources/check',
        { method: 'POST' },
      ),
    classifications: (entity = '*') =>
      req<{ entity_id: string; rows: ResolvedClassification[] }>(
        `/api/admin/classifications?entity=${encodeURIComponent(entity)}`,
      ),
    setClassification: (input: {
      entity?: string;
      hs_code: string;
      category: ExportCategory;
      note?: string | null;
      source_url?: string | null;
      source_label?: string | null;
    }) =>
      req<{ ok: true }>('/api/admin/classifications', {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    clearClassification: (entity: string, hsCode: string) =>
      req<{ ok: true }>(
        `/api/admin/classifications?entity=${encodeURIComponent(entity)}&hs_code=${encodeURIComponent(hsCode)}`,
        { method: 'DELETE' },
      ),

    // Manual CSV upload workflow. Order matters on the worker: validate (writes
    // nothing) -> stage (POST /upload, stages only) -> confirm (writes rows).
    manual: {
      status: (slug: string) =>
        req<ManualStatusResponse>(`/api/admin/manual/status?slug=${encodeURIComponent(slug)}`),
      datasets: () => req<ManualDatasetsResponse>('/api/admin/manual/datasets'),
      uploads: (slug: string) =>
        req<ManualUploadsResponse>(`/api/admin/manual/uploads?slug=${encodeURIComponent(slug)}`),
      upload: (id: string) =>
        req<ManualUploadDetail>(`/api/admin/manual/upload/${encodeURIComponent(id)}`),
      validate: (input: { slug: string; dataset: DatasetCode; content: string }) =>
        req<ManualValidateResponse>('/api/admin/manual/validate', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      stage: (input: {
        slug: string;
        dataset: DatasetCode;
        filename?: string;
        content: string;
        period?: string;
        source_name?: string;
        source_url?: string;
        import_mode: ManualImportMode;
      }) =>
        req<ManualStageResponse>('/api/admin/manual/upload', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      confirm: (id: string) =>
        req<ManualConfirmResult>(`/api/admin/manual/upload/${encodeURIComponent(id)}/confirm`, {
          method: 'POST',
        }),
      revert: (id: string) =>
        req<ManualRevertResult>(`/api/admin/manual/upload/${encodeURIComponent(id)}/revert`, {
          method: 'POST',
        }),
      analyse: (slug: string) =>
        req<ManualAnalyseResult>('/api/admin/manual/analyse', {
          method: 'POST',
          body: JSON.stringify({ slug }),
        }),
      templateBlob: (dataset: DatasetCode) =>
        adminBlob(`/api/admin/manual/template/${encodeURIComponent(dataset)}`),
      readme: (dataset: DatasetCode) =>
        adminText(`/api/admin/manual/template/${encodeURIComponent(dataset)}/readme`),
      fileBlob: (id: string) =>
        adminBlob(`/api/admin/manual/upload/${encodeURIComponent(id)}/download`),
    },
  },

  // Read-only aggregates for the owner portal. Every path sits under
  // /api/admin so req() attaches the admin bearer automatically.
  portal: {
    overview: () => req<PortalOverview>('/api/admin/portal/overview'),
    pipeline: () =>
      req<{ runs: PortalRun[]; countries: PortalCountryRow[] }>('/api/admin/portal/pipeline'),
    users: (q?: string) =>
      req<{
        users: PortalUser[];
        by_tier: { tier: string; n: number }[];
        signups_by_day: { day: string; n: number }[];
      }>(`/api/admin/portal/users${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    network: () =>
      req<{
        cards: PortalCard[];
        activity: { conversations: number; messages: number; messages_7d: number; ratings: number };
        recent_ratings: PortalRating[];
      }>('/api/admin/portal/network'),
    premium: () =>
      req<{
        by_kind: { kind: string; n: number }[];
        top_followed: { kind: string; value: string; label: string | null; followers: number }[];
        feed: { items: number; unread: number; premium_items: number };
        billing: PortalBillingEvent[];
      }>('/api/admin/portal/premium'),
    sources: (health?: SourceHealth) =>
      req<{ sources: PortalSource[]; count: number }>(
        `/api/admin/portal/sources${health ? `?health=${health}` : ''}`,
      ),
    content: () => req<{ playbooks: PortalPlaybook[] }>('/api/admin/portal/content'),
    setup: () => req<PortalSetup>('/api/admin/portal/setup'),
    config: () => req<PortalConfig>('/api/admin/portal/config'),
    setConfig: (code: string, value: string) =>
      req<{ code: string; value: string; reverted: boolean }>(
        `/api/admin/portal/config/${encodeURIComponent(code)}`,
        { method: 'PUT', body: JSON.stringify({ value }) },
      ),
    resetConfig: (code: string) =>
      req<{ code: string; value: string }>(
        `/api/admin/portal/config/${encodeURIComponent(code)}/reset`,
        { method: 'POST' },
      ),
    grantPremium: (id: string, days: number, replace = false) =>
      req<{ tier: string; tier_expires_at: string }>(`/api/admin/portal/users/${encodeURIComponent(id)}/premium`, {
        method: 'POST',
        body: JSON.stringify({ days, replace }),
      }),
    revokePremium: (id: string) =>
      req<{ tier: string }>(`/api/admin/portal/users/${encodeURIComponent(id)}/premium/revoke`, { method: 'POST' }),
    payments: () => req<{ payments: PortalPayment[] }>('/api/admin/portal/payments'),
    decidePayment: (id: string, action: 'confirm' | 'reject') =>
      req<{ status: string; period_end?: string }>(`/api/admin/portal/payments/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
  },

  auth: {
    me: () =>
      req<{
        user: SessionUser | null;
        entitled?: boolean;
        has_card?: boolean;
        card_published?: boolean;
        unread?: number;
        feed_unread?: number;
        subscriptions?: number;
      }>('/api/auth/me'),
    register: (input: {
      email: string;
      password: string;
      full_name: string;
      country_iso3?: string;
    }) =>
      req<{ user: SessionUser }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    login: (input: { email: string; password: string }) =>
      req<{ user: SessionUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    logout: () => req<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
    setTier: (tier: 'free' | 'premium') =>
      req<{ tier: string }>('/api/auth/tier', { method: 'POST', body: JSON.stringify({ tier }) }),
    /** Close the account and remove the data. Needs the current password. */
    close: (password: string) =>
      req<{ closed: true }>('/api/auth/close', {
        method: 'POST',
        body: JSON.stringify({ password }),
      }),
  },

  network: {
    myCard: () => req<{ card: BusinessCard | null }>('/api/network/cards/me'),
    saveCard: (input: BusinessCardInput) =>
      req<{ card: BusinessCard }>('/api/network/cards/me', {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    /** Remove your own card. Unpublishing hides it; this removes the row. */
    deleteCard: () =>
      req<{ deleted: true }>('/api/network/cards/me', { method: 'DELETE' }),
    discover: (params: Record<string, string | undefined> = {}) => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
      const s = qs.toString();
      return req<{ cards: BusinessCard[]; count: number }>(
        `/api/network/cards${s ? `?${s}` : ''}`,
      );
    },
    card: (id: string) =>
      req<{ card: BusinessCard; ratings: Rating[] }>(`/api/network/cards/${id}`),
    startConversation: (input: { to_user_id: string; subject?: string; body?: string }) =>
      req<{ conversation_id: string }>('/api/network/conversations', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    conversations: () =>
      req<{ conversations: ConversationSummary[] }>('/api/network/conversations'),
    messages: (id: string) =>
      req<{ messages: Message[]; other: { id: string; name: string; company: string | null } }>(
        `/api/network/conversations/${id}/messages`,
      ),
    send: (id: string, body: string) =>
      req<{ message: Message }>(`/api/network/conversations/${id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      }),
    rate: (input: { subject_id: string; score: number; dealt_in?: string; comment?: string }) =>
      req<{ ok: true }>('/api/network/ratings', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
  },

  freshness: () =>
    req<{
      comtrade_note: string;
      recorded_at: string | null;
      countries: { iso3: string; name: string; national_source: { name: string; url: string | null; frequency: string; note: string | null } | null; flows: { flow: string; comtrade_latest_year: number | null; national_latest_period: string | null; national_ytd: { pct: number; through: string; periods: number } | null }[] }[];
    }>('/api/freshness'),
  nationalAdmin: {
    overview: () =>
      req<{
        sources: { country_iso3: string; source_name: string; source_url: string | null; frequency: string; note: string | null }[];
        uploads: { id: string; filename: string; rows_read: number; rows_loaded: number; status: string; uploaded_at: string }[];
        priority: string[];
        formats: Record<string, string>;
      }>('/api/admin/national'),
    addSource: (input: { country_iso3: string; source_name: string; source_url?: string; frequency: string; note?: string }) =>
      req<{ country_iso3: string }>('/api/admin/national/sources', { method: 'POST', body: JSON.stringify(input) }),
    upload: async (input: { filename: string; content: string; dry_run: boolean; replace: boolean }) => {
      const headers = new Headers({ 'content-type': 'application/json' });
      const token = getAdminToken();
      if (token) headers.set('authorization', `Bearer ${token}`);
      const res = await fetch('/api/admin/national/upload', { method: 'POST', headers, body: JSON.stringify(input), credentials: 'same-origin' });
      return (await res.json()) as { ok: boolean; rows_read?: number; rows_loaded?: number; problems: { row: number; column: string; message: string }[]; error?: string };
    },
    revert: (id: string) => req<{ ok: true }>(`/api/admin/national/uploads/${id}`, { method: 'DELETE' }),
    templateBlob: () => adminBlob('/api/admin/national/template'),
    toolkitBlob: () => adminBlob('/api/admin/toolkit/national'),
  },
  intelAdmin: {
    icio: () => req<IntelAdminIcio>('/api/admin/intel/icio'),
    icioUpload: (file: File, onProgress: (pct: number) => void) => new Promise<{ ok: boolean; note?: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', `/api/admin/intel/icio/${encodeURIComponent(file.name)}`);
      xhr.setRequestHeader('content-type', 'application/octet-stream');
      const token = getAdminToken();
      if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((100 * e.loaded) / e.total)); };
      xhr.onerror = () => reject(new Error('The upload could not be sent'));
      xhr.onload = () => {
        let out: { ok?: boolean; error?: string; note?: string } = {};
        try { out = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve({ ok: true, note: out.note });
        else reject(new Error(out.error ?? `Upload failed (${xhr.status})`));
      };
      xhr.send(file);
    }),
    icioRemove: (name: string) => req<{ ok: true }>(`/api/admin/intel/icio/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  },
  agent: {
    status: () => req<AgentStatus>('/api/agent/status'),
    chat: (message: string, history: { role: 'user' | 'assistant'; content: string }[], state?: AgentState) =>
      req<AgentReply>('/api/agent/chat', { method: 'POST', body: JSON.stringify({ message, history, state }) }),
  },
  agentAdmin: {
    settings: () => req<AgentSettings>('/api/admin/agent/settings'),
    save: (patch: Partial<Pick<AgentSettings, 'enabled' | 'provider' | 'model' | 'base_url' | 'daily_user_cap' | 'daily_global_cap' | 'max_output_tokens'>>) =>
      req<AgentSettings>('/api/admin/agent/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    setToken: (token: string) => req<AgentSettings>('/api/admin/agent/token', { method: 'PUT', body: JSON.stringify({ token }) }),
    clearToken: () => req<AgentSettings>('/api/admin/agent/token', { method: 'DELETE' }),
    test: () => req<{ ok: boolean; model?: string; reply?: string; ms?: number; kind?: string; message?: string }>('/api/admin/agent/test', { method: 'POST', body: '{}' }),
    stats: () => req<AgentStats>('/api/admin/agent/stats'),
  },  intel: {
    list: (q = '') => req<{ products: IntelListRow[] }>(`/api/intel${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    product: (hs6: string) => req<ProductIntel>(`/api/intel/${encodeURIComponent(hs6)}`),
    mapping: (hs6: string) => req<IntelMapping>(`/api/intel/${encodeURIComponent(hs6)}/mapping`),
    gravity: (hs6: string) => req<IntelGravity>(`/api/intel/${encodeURIComponent(hs6)}/gravity`),
    regions: () => req<{ regions: IntelRegion[] }>('/api/intel/io/regions'),
    io: (country: string, industry: string) => req<IntelIo>(`/api/intel/io/${encodeURIComponent(country)}/${encodeURIComponent(industry)}`),
  },
  credit: {
    countries: () => req<{ countries: CreditCountryRow[] }>('/api/credit'),
    country: (iso3: string) => req<CreditCountry>(`/api/credit/${encodeURIComponent(iso3.toUpperCase())}`),
    history: (iso3: string, seriesId: string) => req<CreditHistory>(`/api/credit/${encodeURIComponent(iso3.toUpperCase())}/history?series=${encodeURIComponent(seriesId)}`),
  },
  creditAdmin: {
    overview: () => req<CreditAdminOverview>('/api/admin/credit'),
    saveSeries: (body: Record<string, unknown>) => req<{ id: string; note?: string }>('/api/admin/credit/series', { method: 'POST', body: JSON.stringify(body) }),
    saveCountry: (body: { country_iso3: string; preferred_source?: string; is_active?: boolean; currency?: string }) => req<{ ok: true; note?: string }>('/api/admin/credit/country', { method: 'POST', body: JSON.stringify(body) }),
    saveMap: (body: Record<string, unknown>) => req<{ ok: true }>('/api/admin/credit/sector-map', { method: 'POST', body: JSON.stringify(body) }),
    templateBlob: () => adminBlob('/api/admin/credit/template'),
    queue: () => req<{ pending: CreditQueueFile[]; done: CreditQueueFile[]; rejected: (CreditQueueFile & { reason: string | null })[] }>('/api/admin/credit/queue'),
    queueUpload: async (file: File) => {
      const headers = new Headers({ 'content-type': 'application/octet-stream' });
      const token = getAdminToken();
      if (token) headers.set('authorization', `Bearer ${token}`);
      const res = await fetch(`/api/admin/credit/queue/${encodeURIComponent(file.name)}`, { method: 'PUT', headers, body: file, credentials: 'same-origin' });
      const out = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; note?: string };
      if (!res.ok) throw new Error(out.error ?? `Upload failed (${res.status})`);
      return out;
    },
    queueRemove: (name: string) => req<{ ok: true }>(`/api/admin/credit/queue/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    requestRun: (body: { countries?: string[]; backfill?: boolean }) => req<{ ok: true; id: string; already?: boolean; note?: string }>('/api/admin/credit/run', { method: 'POST', body: JSON.stringify(body) }),
  },
  financeCountries: () => req<{ countries: { country_iso3: string; country_name: string; institutions: number }[] }>('/api/finance'),
  finance: (country: string) =>
    req<{
      country: string;
      country_name: string;
      country_slug: string | null;
      last_period: string | null;
      year: string | null;
      institutions: { code: string; name: string; kind: string; website: string | null; metrics: FinMetric[] }[];
      sector: { code: string; name: string; metrics: FinMetric[] } | null;
      central_bank: { code: string; name: string; website: string | null; metrics: FinMetric[] } | null;
      metric_defs: { code: string; label: string }[];
      rankings: { metric_code: string; label: string; better: string; ranked: { rank: number; institution_code: string; value: number; unit: string; period: string; rate_type: string | null }[] }[];
      insights: { id: string; title: string; text: string; evidence: string[] }[];
      fees: { metric_code: string; label: string; rows: { institution_code: string; name: string; value: number; period: string; source_note: string }[] }[];
      trends: { metric_code: string; label: string; banks: { code: string; name: string; points: { period: string; value: number; change_pct: number | null; source_note: string }[] }[] }[];
      scorecard: { id: string; title: string; better: 'higher' | 'lower'; basis: string; ranked: { code: string; name: string; value: number; display: string }[] }[];
      depositor: {
        period: string | null;
        sector: { label: string; value: number; period: string; source_note: string }[];
        investment: { label: string; value: number; period: string; source_note: string }[];
        banks: { bank: string; label: string; value: number; period: string; source_note: string }[];
      };
      sources: string[];
    }>(`/api/finance/${encodeURIComponent(country)}`),
  financeAdmin: {
    overview: () =>
      req<{
        institutions: { code: string; name: string; country_iso3: string; kind: string; website: string | null; is_active: number }[];
        metric_defs: { code: string; label: string; units: string; is_rate: number; better: string }[];
        uploads: { id: string; filename: string; rows_read: number; rows_loaded: number; status: string; uploaded_by: string | null; uploaded_at: string }[];
      }>('/api/admin/finance'),
    addInstitution: (input: { code: string; name: string; country_iso3: string; kind?: string; website?: string }) =>
      req<{ code: string }>('/api/admin/finance/institutions', { method: 'POST', body: JSON.stringify(input) }),
    upload: async (input: { filename: string; content: string; dry_run: boolean; replace: boolean }) => {
      const headers = new Headers({ 'content-type': 'application/json' });
      const token = getAdminToken();
      if (token) headers.set('authorization', `Bearer ${token}`);
      const res = await fetch('/api/admin/finance/upload', { method: 'POST', headers, body: JSON.stringify(input), credentials: 'same-origin' });
      return (await res.json()) as { ok: boolean; rows_read?: number; rows_loaded?: number; problems: { row: number; column: string; message: string }[]; error?: string };
    },
    revert: (id: string) => req<{ ok: true }>(`/api/admin/finance/uploads/${id}`, { method: 'DELETE' }),
    templateBlob: () => adminBlob('/api/admin/finance/template'),
    toolkitBlob: () => adminBlob('/api/admin/toolkit/finance'),
  },
  media: {
    list: () =>
      req<{
        categories: { code: string; label: string; help: string | null }[];
        images: { id: string; category: string; subject: string | null; title: string | null; alt_text: string; content_type: string; bytes: number; uploaded_by: string | null; uploaded_at: string; is_active: number; url: string }[];
        max_bytes: number;
      }>('/api/admin/media'),
    upload: async (form: FormData) => {
      const headers = new Headers();
      const token = getAdminToken();
      if (token) headers.set('authorization', `Bearer ${token}`);
      const res = await fetch('/api/admin/media', { method: 'POST', body: form, headers, credentials: 'same-origin' });
      const b = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(b.error ?? `Upload failed (${res.status})`);
      return b;
    },
    setActive: (id: string, is_active: boolean) =>
      req<{ ok: true }>(`/api/admin/media/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active }) }),
    remove: (id: string) => req<{ ok: true }>(`/api/admin/media/${id}`, { method: 'DELETE' }),
  },
  canvas: {
    list: () => req<{ canvases: { id: string; title: string; country_slug: string; hs_code: string; role: string; lang: string; updated_at: string }[] }>('/api/canvas'),
    create: (input: { country: string; hs: string; role: 'supply' | 'procurement'; lang: 'en'; budget?: number }) =>
      req<{ id: string; title: string }>('/api/canvas', { method: 'POST', body: JSON.stringify(input) }),
    get: (id: string) =>
      req<{
        id: string; title: string; country_slug: string; hs_code: string; role: string; lang: 'en'; updated_at: string;
        blocks: Record<string, { text: string; source: 'data' | 'typical' | 'user' }[]>;
        defs: { key: string; label: string; help: string }[];
        next: { guide: string; finance: string };
      }>(`/api/canvas/${encodeURIComponent(id)}`),
    save: (id: string, blocks: Record<string, { text: string; source: string }[]>) =>
      req<{ ok: true }>(`/api/canvas/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ blocks }) }),
    regenerate: (id: string, lang: 'en') =>
      req<{ ok: true }>(`/api/canvas/${encodeURIComponent(id)}/regenerate`, { method: 'POST', body: JSON.stringify({ lang }) }),
    exportText: (id: string) => adminBlobPlain(`/api/canvas/${encodeURIComponent(id)}/export`),
    remove: (id: string) => req<{ deleted: true }>(`/api/canvas/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  forecast: (country: string, flow: 'X' | 'M' = 'X') =>
    req<{
      country: string;
      country_name: string;
      flow: string;
      model: string;
      items: { hs6: string; name: string; base_year: number; base_value_usd: number; p_grow: number; growth_pred: number; growth_low: number; growth_high: number }[];
    }>(`/api/forecast/${encodeURIComponent(country)}?flow=${flow}`),
  premium: {
    subscriptions: () => req<{ subscriptions: Subscription[] }>('/api/premium/subscriptions'),
    follow: (input: { kind: SubscriptionKind; value: string; label?: string }) =>
      req<{ ok: true }>('/api/premium/subscriptions', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    unfollow: (id: string) =>
      req<{ deleted: true }>(`/api/premium/subscriptions/${id}`, { method: 'DELETE' }),

    feed: () =>
      req<{ items: FeedItem[]; unread: number; entitled: boolean; locked_count: number }>(
        '/api/premium/feed',
      ),
    markRead: (id?: string) =>
      req<{ ok: true }>('/api/premium/feed/read', {
        method: 'POST',
        body: JSON.stringify(id ? { id } : {}),
      }),

    playbooks: (params: Record<string, string | undefined> = {}) => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
      const s = qs.toString();
      return req<{ playbooks: PlaybookSummary[]; entitled: boolean }>(
        `/api/premium/playbooks${s ? `?${s}` : ''}`,
      );
    },
    playbook: (slug: string) =>
      req<{ playbook: Playbook; entitled: boolean }>(`/api/premium/playbooks/${slug}`),

    plans: () => req<{ plans: Plan[]; provider: string; min_minor?: number; max_minor?: number }>('/api/premium/billing/plans'),
    checkout: (plan: string, amountUsd?: number) =>
      req<{
        provider: string;
        checkout_url?: string;
        activated?: boolean;
        period_end?: string;
        note?: string;
        payment?: WisePayment['payment'];
        details?: WisePayment['details'];
      }>('/api/premium/billing/checkout', { method: 'POST', body: JSON.stringify({ plan, amount_usd: amountUsd }) }),
    wise: () => req<WisePayment>('/api/premium/billing/wise'),
    wiseClaim: (reference: string, note: string) =>
      req<{ claimed: boolean }>('/api/premium/billing/wise/claim', { method: 'POST', body: JSON.stringify({ reference, note }) }),
    cancel: () => req<{ tier: string }>('/api/premium/billing/cancel', { method: 'POST' }),
    history: () =>
      req<{
        events: Record<string, unknown>[];
        tier: string;
        tier_expires_at: string | null;
        entitled: boolean;
      }>('/api/premium/billing/history'),
  },
};
