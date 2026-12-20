import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabasePublicConfig {
  supabaseUrl: string | null;
  supabasePublishableKey: string | null;
}

let cachedConfig: SupabasePublicConfig | null = null;
let cachedClient: SupabaseClient | null = null;

/**
 * Fetches the non-secret Supabase project configuration from the server so no
 * project URL or key needs to be duplicated in client bundles or build args.
 */
export async function fetchSupabasePublicConfig(): Promise<SupabasePublicConfig> {
  if (cachedConfig) return cachedConfig;
  const res = await fetch('/api/auth/public-config', { credentials: 'include' });
  if (!res.ok) {
    throw new Error('Could not load Supabase configuration from server.');
  }
  const data = (await res.json()) as Partial<SupabasePublicConfig>;
  cachedConfig = {
    supabaseUrl: data.supabaseUrl || null,
    supabasePublishableKey: data.supabasePublishableKey || null,
  };
  return cachedConfig;
}

/**
 * Returns a lazily initialized browser Supabase client (for Auth, Storage,
 * or Realtime), or null if Supabase is not configured on the server.
 */
export async function getSupabaseBrowserClient(): Promise<SupabaseClient | null> {
  if (cachedClient) return cachedClient;
  const config = await fetchSupabasePublicConfig();
  if (!config.supabaseUrl || !config.supabasePublishableKey) {
    return null;
  }
  cachedClient = createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return cachedClient;
}

/**
 * Exchanges a live Supabase Auth access token for this app's server-backed
 * session cookie via POST /api/auth/supabase-session.
 */
export async function exchangeSupabaseAccessToken(accessToken: string): Promise<Response> {
  return fetch('/api/auth/supabase-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ accessToken }),
  });
}
