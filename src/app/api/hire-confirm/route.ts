import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServerSupabaseClient } from '@/lib/supabase-server'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const id = searchParams.get('id')
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://shipstacked.com'

  if (!id) {
    return NextResponse.redirect(siteUrl + '/hire-confirm?status=invalid')
  }

  // The confirming party is the signed-in user. The emailed link still carries
  // ?role=, but it is ignored: the side is derived from the session email, so
  // one party cannot confirm for the other.
  const authClient = await createServerSupabaseClient()
  const { data: { user } } = await authClient.auth.getUser()
  if (!user?.email) {
    return NextResponse.redirect(siteUrl + '/hire-confirm?status=signin')
  }

  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )

  const { data: confirmation } = await admin
    .from('hire_confirmations')
    .select('*')
    .eq('id', id)
    .maybeSingle()

  if (!confirmation) {
    return NextResponse.redirect(siteUrl + '/hire-confirm?status=invalid')
  }

  const me = user.email.toLowerCase()
  const update: any = {}
  if ((confirmation.builder_email || '').toLowerCase() === me) update.builder_confirmed = true
  if ((confirmation.employer_email || '').toLowerCase() === me) update.employer_confirmed = true
  // One account may not be both sides of a hire.
  if (Object.keys(update).length !== 1) {
    return NextResponse.redirect(siteUrl + '/hire-confirm?status=invalid')
  }

  const { data: updated } = await admin
    .from('hire_confirmations')
    .update(update)
    .eq('id', id)
    .select()
    .single()

  // If both confirmed, mark as confirmed and update hire counts
  if (updated?.builder_confirmed && updated?.employer_confirmed && !confirmation.confirmed_at) {
    await admin
      .from('hire_confirmations')
      .update({ confirmed_at: new Date().toISOString() })
      .eq('id', id)

    // Increment builder hire count
    const { data: profile } = await admin
      .from('profiles')
      .select('hire_count')
      .eq('email', confirmation.builder_email)
      .maybeSingle()

    if (profile) {
      await admin
        .from('profiles')
        .update({ hire_count: (profile.hire_count || 0) + 1 })
        .eq('email', confirmation.builder_email)
    }

    return NextResponse.redirect(siteUrl + '/hire-confirm?status=complete')
  }

  return NextResponse.redirect(siteUrl + '/hire-confirm?status=waiting')
}
