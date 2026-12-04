import { NextResponse } from 'next/server'
import { randomBytes } from 'crypto'
import { createServerSupabaseClient } from '@/lib/supabase-server'

// OAuth state is a random single-use nonce held in an httpOnly cookie, not a
// value derived from the user. The callback requires the same signed-in user
// and a matching cookie, and resolves the profile from the session.
import { GITHUB_STATE_COOKIE } from '@/lib/github/oauth-state'

export async function GET() {
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.redirect(new URL('/login', process.env.NEXT_PUBLIC_SITE_URL!))
  }

  const clientId = process.env.GITHUB_CLIENT_ID!
  const redirectUri = `${process.env.NEXT_PUBLIC_SITE_URL}/api/github/callback`
  const scope = 'read:user,repo'
  const state = randomBytes(32).toString('hex')

  const githubAuthUrl =
    `https://github.com/login/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scope)}&state=${state}`

  const res = NextResponse.redirect(githubAuthUrl)
  res.cookies.set(GITHUB_STATE_COOKIE, `${state}.${user.id}`, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/api/github',
    maxAge: 600,
  })
  return res
}
