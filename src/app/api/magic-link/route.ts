import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { rateLimit } from '@/lib/rateLimit'

// Post-checkout sign-in for pay-first buyers. The Stripe session_id travels in
// the success URL, and checkout accepts any email from a signed-out buyer, so
// knowing a session_id must never be enough to sign in. The sign-in link is
// therefore EMAILED to the subscription's address (proving inbox control) and
// never returned in the response. The response carries no email either.
export async function POST(req: Request) {
  const { session_id } = await req.json().catch(() => ({}))
  if (!session_id || typeof session_id !== 'string') {
    return NextResponse.json({ error: 'No session_id' }, { status: 400 })
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )

  const { data: sub } = await supabase
    .from('subscriptions')
    .select('email')
    .eq('stripe_session_id', session_id)
    .maybeSingle()

  // 404 while the webhook has not written the row yet; the success page polls.
  if (!sub?.email) return NextResponse.json({ error: 'Subscription not found' }, { status: 404 })

  // At most two emails per checkout session per hour.
  const rl = await rateLimit(`magic-link:${session_id}`, 3600, 2)
  if (!rl.success) return NextResponse.json({ sent: true })

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://shipstacked.com'
  const { data: linkData } = await supabase.auth.admin.generateLink({
    type: 'magiclink',
    email: sub.email,
    options: { redirectTo: `${siteUrl}/auth/callback` }
  })

  const magicLink = linkData?.properties?.action_link
  if (!magicLink) return NextResponse.json({ error: 'Failed to generate link' }, { status: 500 })

  try {
    const { error: sendError } = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: 'ShipStacked <hello@shipstacked.com>',
      to: sub.email,
      subject: 'Your ShipStacked sign-in link',
      html: `
        <div style="font-family: -apple-system, sans-serif; max-width: 480px; margin: 0 auto; padding: 2rem;">
          <h1 style="font-size: 22px; font-weight: 700; color: #1d1d1f;">Sign in to ShipStacked</h1>
          <p style="color: #6e6e73; font-size: 15px; line-height: 1.6;">Your Full Access subscription is confirmed. Use this link to sign in and set your password.</p>
          <a href="${magicLink}" style="display: inline-block; margin: 1.5rem 0 1rem; padding: 0.875rem 2rem; background: #0071e3; color: white; border-radius: 20px; text-decoration: none; font-size: 15px; font-weight: 600;">Access your account →</a>
          <p style="color: #aeaeb2; font-size: 12px;">If you did not just subscribe to ShipStacked, ignore this email.</p>
        </div>
      `,
    })
    if (sendError) throw sendError
  } catch (e) {
    console.error('magic-link email failed:', e)
    return NextResponse.json({ error: 'Failed to send link' }, { status: 500 })
  }

  return NextResponse.json({ sent: true })
}
