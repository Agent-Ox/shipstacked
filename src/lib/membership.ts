import { createClient } from '@supabase/supabase-js'

// One paywall check for every entry point (cookie routes and API-key routes), so
// an API key never unlocks what the signed-in path charges for.
export const MESSAGING_PRODUCTS = ['full_access'] as const
export const JOB_POST_PRODUCTS = ['job_post', 'full_access'] as const

export async function hasActiveSubscription(
  email: string | null | undefined,
  products: ReadonlyArray<string>,
): Promise<boolean> {
  if (!email) return false
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )
  const now = new Date().toISOString()
  const { data } = await admin
    .from('subscriptions')
    .select('id')
    .eq('email', email)
    .eq('status', 'active')
    .in('product', [...products])
    .or(`expires_at.is.null,expires_at.gt.${now}`)
    .limit(1)
  return !!data && data.length > 0
}
