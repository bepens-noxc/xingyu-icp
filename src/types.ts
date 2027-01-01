// Shared Cloudflare Workers API contracts. D1/Fetcher/Web APIs come from
// @cloudflare/workers-types; this file has no runtime imports or Node APIs.
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

export interface ApiContext {
  request: Request;
  env: Partial<Env>;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface UserRow {
  id: number;
  email: string;
  name: string;
  password_hash: string;
  password_salt: string;
  password_iterations: number;
  is_admin: 0 | 1;
  created_at: string;
}

export type UserIdentityRow = Pick<UserRow, 'id' | 'email' | 'name' | 'is_admin'>;

export interface UserView {
  id: number;
  email: string;
  name: string;
  isAdmin: boolean;
}

export type SiteStatus = 'pending' | 'approved' | 'rejected';

export interface SiteRow {
  id: number;
  user_id: number;
  number: string;
  domain: string;
  url: string;
  name: string;
  webmaster_name: string;
  description: string;
  status: SiteStatus;
  created_at: string;
  submitted_at: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  reviewed_at: string | null;
  reviewed_by: number | null;
}

export type PublicSiteRow = Pick<SiteRow,
  'id' | 'number' | 'domain' | 'url' | 'name' | 'webmaster_name' | 'description' | 'approved_at'>;

export interface AdminSiteRow extends SiteRow {
  email: string;
}

export interface PublicSite {
  id: number;
  number: string;
  domain: string;
  url: string;
  name: string;
  webmasterName: string;
  description: string;
  // The same projection is used for an owner's not-yet-approved application.
  approvedAt: string | null;
}

export interface OwnerSite extends PublicSite {
  status: SiteStatus;
  createdAt: string;
  submittedAt: string | null;
  rejectionReason: string | null;
}

export interface AdminSite extends OwnerSite {
  email: string;
}

export interface WebsiteURL {
  domain: string;
  url: string;
}

export interface NumberAvailability {
  number: string;
  available: boolean;
}

export interface NumbersResponse {
  group: number;
  page: number;
  pages: number;
  numbers: NumberAvailability[];
  total: number;
  availableTotal: number;
}

export interface PublicResponse {
  sites: PublicSite[];
  total: number;
  page: number;
  pages: number;
  stats: { approved: number };
}

export type HealthResponse =
  | { ok: true; database: 'ready'; schema: 'current' }
  | { error: string; database: 'missing' | 'unavailable'; schema: 'unknown' }
  | { error: string; database: 'ready'; schema: 'empty' | 'outdated' };

// External JSON remains unknown until the endpoint's field validators accept it.
export type JsonObject = Record<string, unknown>;

export interface TableInfoRow {
  cid: number;
  name: string;
  type: string;
  notnull: 0 | 1;
  dflt_value: string | null;
  pk: number;
}
