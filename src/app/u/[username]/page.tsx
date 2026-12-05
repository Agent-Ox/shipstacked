import { supabase } from '@/lib/supabase'
import { getEntityModes } from '@/lib/user'
import { getPublishedProfile } from '@/lib/profiles'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import ShareButtons from './ShareButtons'
import { ProfileViewTracker, MessageButton } from './ProfileAnalytics'
import { buildPersonJsonLd } from '@/lib/jsonld/person'
import { informative } from '@/lib/badge'
import { getAtlasRolesForSubject } from '@/lib/atlas/matching'
import { extractHost, isSharedDocHost } from '@/lib/ranking/quality-score'
import { createClient } from '@supabase/supabase-js'
import { serializeJsonLd } from '@/lib/jsonld/serialize'

// profiles.email is not readable with the public key, so the full published
// row is read server-side with the service role. Only chosen fields reach the
// browser.
const profileReader = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

export async function generateMetadata(
  { params }: { params: Promise<{ username: string }> }
): Promise<Metadata> {
  const { username } = await params
  const profile = await getPublishedProfile(profileReader(), username)

  if (!profile) return { title: 'Profile not found' }

  const title = `${profile.full_name} — AI-native builder on ShipStacked`
  const description = profile.bio || profile.about?.slice(0, 155) || `${profile.full_name} is a verified AI-native builder. View their projects on ShipStacked.`
  const url = `https://shipstacked.com/u/${username}`

  return {
    title, description,
    alternates: { canonical: url },
    openGraph: { title, description, url, type: 'profile', images: [{ url: `https://shipstacked.com/og?v=2&type=builder&name=${encodeURIComponent(profile.full_name || '')}&role=${encodeURIComponent(profile.role || '')}&verified=${profile.verified ? 'true' : 'false'}&location=${encodeURIComponent(profile.location || '')}&avatar=${encodeURIComponent(profile.avatar_url || '')}`, width: 1200, height: 630, alt: title }] },
    twitter: { card: 'summary_large_image', title, description, images: [`https://shipstacked.com/og?v=2&type=builder&name=${encodeURIComponent(profile.full_name || '')}&role=${encodeURIComponent(profile.role || '')}&verified=${profile.verified ? 'true' : 'false'}&location=${encodeURIComponent(profile.location || '')}&avatar=${encodeURIComponent(profile.avatar_url || '')}`] },
  }
}

export default async function ProfilePage({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params

  const profile = await getPublishedProfile(profileReader(), username)

  if (!profile) notFound()

  // Works-with team (Phase 4 §H.5) — only when linked AND the team is published.
  // Service-role read (matches §F/§G) to avoid anon-grant ambiguity on the new
  // team tables. Unpublished/missing → null → renders nothing + no worksFor.
  let worksWithTeam: { slug: string; team_name: string; logo_url: string | null } | null = null
  if (profile.team_entity_id) {
    const teamAdmin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
    const { data: teamEnt } = await teamAdmin
      .from('entities')
      .select('slug, display_name')
      .eq('id', profile.team_entity_id)
      .eq('kind', 'team')
      .maybeSingle()
    if (teamEnt) {
      const { data: tp } = await teamAdmin
        .from('team_profiles')
        .select('team_name, logo_url, published')
        .eq('entity_id', profile.team_entity_id)
        .maybeSingle()
      if (tp?.published) {
        worksWithTeam = { slug: teamEnt.slug, team_name: tp.team_name || teamEnt.display_name, logo_url: tp.logo_url ?? null }
      }
    }
  }

  const { data: projects } = await supabase
    .from('projects')
    .select('*')
    .eq('profile_id', profile.id)
    .order('display_order')

  const { data: skills } = await supabase
    .from('skills')
    .select('*')
    .eq('profile_id', profile.id)


  const { data: githubData } = await supabase
    .from('github_data')
    .select('*')
    .eq('profile_id', profile.id)
    .maybeSingle()

  const { data: feedPosts } = await supabase
    .from('posts')
    .select('id, title, problem_solved, outcome, tools_used, time_taken, url, reactions, created_at')
    .eq('profile_id', profile.id)
    .order('created_at', { ascending: false })
    .limit(5)

  // V2 proof receipts (Tier 1 merge — additive). Only surface L1-verified,
  // non-shared-doc receipts — the same bar a receipt must clear to count toward
  // ranking breadth, so engine and surface stay aligned (dead L0 + shared-doc
  // artifacts are not shown as "proof of work"). Hidden entirely when none.
  const { data: rawReceipts } = profile.entity_id ? await supabase
    .from('proof_receipts')
    .select('id, slug, title, description, event_type, atlas_confirmed, atlas_inferred, verification_level, issued_at, artifacts')
    .eq('subject_id', profile.entity_id)
    .eq('visibility', 'public')
    .eq('verification_level', 'L1_artifact_confirmed')
    .order('issued_at', { ascending: false })
    .limit(10)
    : { data: null }
  const receipts = (rawReceipts ?? []).filter((r: any) => {
    const host = extractHost(r.artifacts?.[0]?.url)
    return !host || !isSharedDocHost(host)
  })


  const byCategory = (cat: string) => skills?.filter(s => s.category === cat).map(s => s.name) || []
  const initials = profile.full_name.split(' ').map((w: string) => w[0]).join('').slice(0, 2).toUpperCase()
  const profileUrl = 'https://shipstacked.com/u/' + profile.username
  const allSkillNames = skills?.map(s => s.name) || []

  const { hasSubscription, user: resolvedUser } = await getEntityModes()
  const isAdmin = resolvedUser?.email === 'oxleethomas+admin@gmail.com'
  const hasAccess = !!resolvedUser && (resolvedUser.email === profile.email || hasSubscription || isAdmin)
  // Owner viewing their own page: hasAccess is true (email match) which correctly
  // un-gates their contact/social links, but they must NOT see the self-message CTA.
  const isOwner = !!resolvedUser && resolvedUser.email === profile.email

  const claudeSkills = byCategory('claude_use_case')
  const languages = byCategory('language')
  const frameworks = byCategory('framework')
  const aiTools = byCategory('ai_tool')
  const otherLLMs = byCategory('llm')
  const domains = byCategory('domain')

  const hasLinks = profile.github_url || profile.x_url || profile.linkedin_url || profile.website_url

  // Beacon 1 — full Person markup with shipstacked: extensions, entity link,
  // honest-field hygiene. The 3 fakes have published=false post-Tier-1 so this
  // code path is unreachable for them (profile fetch above returns null → 404).
  let linkedEntity: { external_id: string } | null = null
  if (profile.entity_id) {
    const { data: entityRow } = await supabase
      .from('entities')
      .select('external_id')
      .eq('id', profile.entity_id)
      .maybeSingle()
    linkedEntity = entityRow ?? null
  }
  // Phase 6 §I: Atlas roles for this builder → knowsAbout URLs. Deduped + sorted
  // role IDs; service-role client (the subject_atlas_roles view may not be
  // granted to anon). Empty when no entity / no L1 receipts.
  let builderAtlasRoles: string[] = []
  if (profile.entity_id) {
    const atlasAdmin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
    const rows = await getAtlasRolesForSubject(atlasAdmin, profile.entity_id)
    builderAtlasRoles = [...new Set(rows.map((r) => r.atlas_role))].sort()
  }

  const jsonLd = buildPersonJsonLd({
    profile: {
      username: profile.username,
      full_name: profile.full_name,
      role: profile.role,
      bio: profile.bio,
      about: profile.about,
      location: profile.location,
      github_url: profile.github_url,
      x_url: profile.x_url,
      linkedin_url: profile.linkedin_url,
      website_url: profile.website_url,
      verified: !!profile.verified,
      primary_profession: profile.primary_profession,
      seniority: profile.seniority,
      work_type: profile.work_type,
      day_rate: profile.day_rate,
      timezone: profile.timezone,
      languages: profile.languages,
      entity_id: profile.entity_id,
      avatar_url: profile.avatar_url,
    },
    entity: linkedEntity,
    skills: (skills ?? []).map((s: any) => ({ name: s.name })),
    projects: (projects ?? []).map((p: any) => ({
      title: p.title,
      description: p.description,
      outcome: p.outcome,
      project_url: p.project_url,
    })),
    github: githubData ? {
      github_username: githubData.github_username,
      repos_count: githubData.repos_count,
      commits_90d: githubData.commits_90d,
      top_languages: githubData.top_languages,
    } : null,
    worksForTeamSlug: worksWithTeam?.slug ?? null,
    atlasRoles: builderAtlasRoles,
  })

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }} />
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,wght@0,300;0,400;0,500;0,600;0,700;1,300;1,400&family=DM+Mono:wght@400;500&display=swap');
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        :root {
          --bg: #0a0a0f;
          --bg2: #111118;
          --bg3: #1a1a24;
          --border: rgba(255,255,255,0.08);
          --border-hover: rgba(255,255,255,0.15);
          --text: #f0f0f5;
          --text2: #8888a0;
          --text3: #555568;
          --accent: #6c63ff;
          --accent2: #a78bfa;
          --accent-glow: rgba(108,99,255,0.15);
          --green: #34d399;
          --green-bg: rgba(52,211,153,0.1);
          --sans: 'DM Sans', -apple-system, sans-serif;
          --mono: 'DM Mono', monospace;
        }
        body { background: var(--bg); color: var(--text); font-family: var(--sans); -webkit-font-smoothing: antialiased; }
        .fade-up { opacity: 0; transform: translateY(16px); animation: fadeUp 0.6s ease forwards; animation-fill-mode: forwards; } .fade-up a, .fade-up button { pointer-events: auto; }
        @keyframes fadeUp { to { opacity: 1; transform: translateY(0); } }
        .card { background: var(--bg2); border: 1px solid var(--border); border-radius: 16px; transition: border-color 0.2s; }
        .card:hover { border-color: var(--border-hover); }
        .tag-claude { background: rgba(108,99,255,0.15); color: var(--accent2); border: 1px solid rgba(108,99,255,0.25); font-size: 12px; font-weight: 500; padding: 0.3rem 0.75rem; border-radius: 20px; }
        .tag-skill { background: var(--bg3); color: var(--text2); border: 1px solid var(--border); font-size: 12px; font-weight: 400; padding: 0.3rem 0.75rem; border-radius: 20px; }
        .social-link { display: inline-flex; align-items: center; gap: 6px; padding: 0.5rem 1rem; background: var(--bg3); border: 1px solid var(--border); border-radius: 20px; color: var(--text2); text-decoration: none; font-size: 13px; font-weight: 500; transition: all 0.2s; }
        .social-link:hover { border-color: var(--border-hover); color: var(--text); }
        .section-label { font-size: 11px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text3); margin-bottom: 1rem; font-family: var(--mono); }
        .project-card { background: var(--bg2); border: 1px solid var(--border); border-radius: 16px; padding: 1.75rem; margin-bottom: 1rem; transition: border-color 0.2s; }
        .project-card:hover { border-color: var(--border-hover); }
        .outcome-bar { background: var(--green-bg); border: 1px solid rgba(52,211,153,0.2); border-radius: 10px; padding: 0.75rem 1rem; display: flex; align-items: center; gap: 0.5rem; }
        .how-claude-box { background: rgba(108,99,255,0.06); border: 1px solid rgba(108,99,255,0.15); border-radius: 10px; padding: 0.75rem 1rem; margin-bottom: 0.75rem; }
        .verified-badge { display: inline-flex; align-items: center; gap: 5px; background: linear-gradient(135deg, rgba(52,211,153,0.2), rgba(16,185,129,0.15)); border: 1px solid rgba(52,211,153,0.4); color: #34d399; font-size: 11px; font-weight: 700; padding: 0.25rem 0.7rem; border-radius: 20px; letter-spacing: 0.06em; font-family: var(--mono); box-shadow: 0 0 12px rgba(52,211,153,0.15); }
        .availability-badge { display: inline-flex; align-items: center; gap: 5px; background: var(--green-bg); border: 1px solid rgba(52,211,153,0.2); color: var(--green); font-size: 12px; font-weight: 500; padding: 0.3rem 0.75rem; border-radius: 20px; }
        .availability-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--green); animation: pulse-dot 2s ease infinite; }
        @keyframes pulse-dot { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.5; transform: scale(0.8); } }
        .avatar-ring { width: 88px; height: 88px; border-radius: 50%; background: linear-gradient(135deg, var(--accent), var(--accent2)); display: flex; align-items: center; justify-content: center; font-size: 28px; font-weight: 700; color: white; flex-shrink: 0; overflow: hidden; }
        .mesh-bg { position: fixed; top: 0; left: 0; right: 0; height: 500px; background: radial-gradient(ellipse at 20% 0%, rgba(108,99,255,0.12) 0%, transparent 60%), radial-gradient(ellipse at 80% 0%, rgba(167,139,250,0.08) 0%, transparent 60%); pointer-events: none; z-index: 0; }
        .locked-overlay { position: relative; }
        .locked-blur { filter: blur(6px); user-select: none; pointer-events: none; opacity: 0.4; }
        .locked-cta { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.75rem; }
        @media (max-width: 640px) { .avatar-ring { width: 64px; height: 64px; font-size: 20px; } }
      `}</style>

      <div style={{ minHeight: '100vh', background: 'var(--bg)', fontFamily: 'var(--sans)', position: 'relative' }}>
        <div className="mesh-bg" />

        <div style={{ maxWidth: 720, margin: '0 auto', padding: '3rem 1.5rem 5rem', position: 'relative', zIndex: 1 }}>

          {/* Hero */}
          <div className="fade-up" style={{ marginBottom: '2.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '1.5rem', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
              <div className="avatar-ring">
                {profile.avatar_url ? (
                  <img src={profile.avatar_url} alt={profile.full_name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                ) : (
                  initials
                )}
              </div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: '0.4rem' }}>
                  <h1 style={{ fontSize: 28, fontWeight: 700, letterSpacing: '-0.03em', color: 'var(--text)', lineHeight: 1.1 }}>
                    {profile.full_name}
                  </h1>
                  {profile.verified && <span className="verified-badge">🛡 VERIFIED</span>}
                </div>
                <p style={{ fontSize: 16, color: 'var(--text2)', marginBottom: '0.4rem' }}>{profile.role}</p>
                {profile.location && <p style={{ fontSize: 14, color: 'var(--text3)' }}>📍 {profile.location}</p>}
              </div>
              {informative(profile.availability) && (
                <span className="availability-badge">
                  <span className="availability-dot" />
                  {profile.availability}
                </span>
              )}
            </div>
            {profile.bio && (
              <p style={{ fontSize: 17, color: 'var(--text2)', lineHeight: 1.7, fontWeight: 300, fontStyle: 'italic', borderLeft: '2px solid var(--accent)', paddingLeft: '1rem' }}>
                {profile.bio}
              </p>
            )}
          </div>

          {/* Works with (Phase 4 §H.5) — linked team, published-gated */}
          {worksWithTeam && (
            <a href={`/team/${worksWithTeam.slug}`} className="fade-up" style={{ display: 'block', textDecoration: 'none', marginBottom: '1.5rem', animationDelay: '0.05s' }}>
              <div className="card" style={{ padding: '1rem 1.25rem', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <div style={{ width: 40, height: 40, borderRadius: 10, overflow: 'hidden', flexShrink: 0, background: 'linear-gradient(135deg, #6c63ff, #a78bfa)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 700, color: 'white' }}>
                  {worksWithTeam.logo_url ? <img src={worksWithTeam.logo_url} alt={worksWithTeam.team_name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : worksWithTeam.team_name.slice(0, 2).toUpperCase()}
                </div>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.15rem' }}>Works with</p>
                  <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>{worksWithTeam.team_name}</p>
                </div>
                <span style={{ marginLeft: 'auto', color: 'var(--text3)', fontSize: 18 }}>→</span>
              </div>
            </a>
          )}

          {/* Professional info */}
          {(informative(profile.primary_profession) || profile.seniority || informative(profile.work_type) || informative(profile.day_rate) || profile.timezone || (profile.languages && profile.languages.length > 0)) && (
            <div className="fade-up card" style={{ padding: '1.25rem 1.75rem', marginBottom: '1.5rem', animationDelay: '0.08s' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.25rem' }}>
                {informative(profile.primary_profession) && (
                  <div>
                    <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.25rem', fontFamily: 'var(--mono)' }}>Profession</p>
                    <p style={{ fontSize: 14, color: 'var(--text)', fontWeight: 500 }}>{profile.primary_profession}</p>
                  </div>
                )}
                {profile.seniority && (
                  <div>
                    <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.25rem', fontFamily: 'var(--mono)' }}>Seniority</p>
                    <p style={{ fontSize: 14, color: 'var(--text)', fontWeight: 500 }}>{profile.seniority}</p>
                  </div>
                )}
                {informative(profile.work_type) && (
                  <div>
                    <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.25rem', fontFamily: 'var(--mono)' }}>Work type</p>
                    <p style={{ fontSize: 14, color: 'var(--text)', fontWeight: 500 }}>{profile.work_type}</p>
                  </div>
                )}
                {informative(profile.day_rate) && (
                  <div>
                    <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.25rem', fontFamily: 'var(--mono)' }}>Day rate</p>
                    <p style={{ fontSize: 14, color: 'var(--text)', fontWeight: 500 }}>{profile.day_rate}</p>
                  </div>
                )}
                {profile.timezone && (
                  <div>
                    <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.25rem', fontFamily: 'var(--mono)' }}>Timezone</p>
                    <p style={{ fontSize: 14, color: 'var(--text)', fontWeight: 500 }}>{profile.timezone}</p>
                  </div>
                )}
                {profile.languages && profile.languages.length > 0 && (
                  <div>
                    <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.25rem', fontFamily: 'var(--mono)' }}>Languages</p>
                    <p style={{ fontSize: 14, color: 'var(--text)', fontWeight: 500 }}>{profile.languages.join(', ')}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Contact / Social links — gated */}
          {hasLinks && (
            <div className="fade-up" style={{ marginBottom: '2.5rem', animationDelay: '0.1s' }}>
              {hasAccess ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {profile.github_url && <a href={profile.github_url} target="_blank" className="social-link">GitHub</a>}
                  {profile.x_url && <a href={profile.x_url} target="_blank" className="social-link">X / Twitter</a>}
                  {profile.linkedin_url && <a href={profile.linkedin_url} target="_blank" className="social-link">LinkedIn</a>}
                  {profile.website_url && <a href={profile.website_url} target="_blank" className="social-link">Website</a>}
                </div>
              ) : (
                <div className="locked-overlay card" style={{ padding: '1.25rem' }}>
                  <div className="locked-blur" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {profile.github_url && <span className="social-link">github.com/••••••</span>}
                    {profile.x_url && <span className="social-link">@••••••</span>}
                    {profile.linkedin_url && <span className="social-link">LinkedIn</span>}
                    {profile.website_url && <span className="social-link">••••••.com</span>}
                  </div>
                  <div className="locked-cta">
                    <p style={{ fontSize: 13, color: 'var(--text2)', textAlign: 'center' }}>🔒 Contact details visible to Full Access subscribers</p>
                    <a href="/hirers#pricing" style={{ padding: '0.5rem 1.25rem', background: 'var(--accent)', color: 'white', borderRadius: 20, fontSize: 13, fontWeight: 600, textDecoration: 'none' }}>
                      Get full access
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* About */}
          {profile.about && (
            <div className="fade-up card" style={{ padding: '1.75rem', marginBottom: '1.5rem', animationDelay: '0.15s' }}>
              <p className="section-label">About</p>
              <p style={{ fontSize: 15, color: 'var(--text2)', lineHeight: 1.8, fontWeight: 300 }}>{profile.about}</p>
            </div>
          )}

          {/* AI use cases */}
          {claudeSkills.length > 0 && (
            <div className="fade-up card" style={{ padding: '1.75rem', marginBottom: '1.5rem', animationDelay: '0.2s' }}>
              <p className="section-label">AI use cases</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {claudeSkills.slice(0, 12).map((s: string) => <span key={s} className="tag-claude">{s}</span>)}
                {claudeSkills.length > 12 && <span className="tag-skill">+{claudeSkills.length - 12} more</span>}
              </div>
            </div>
          )}

          {/* GitHub */}
          {profile.github_connected && githubData && (
            <div className="fade-up card" style={{ padding: '1.75rem', marginBottom: '1.5rem', animationDelay: '0.22s' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style={{ color: 'var(--text2)' }}>
                    <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>
                  </svg>
                  <p className="section-label" style={{ margin: 0 }}>GitHub</p>
                </div>
                <a href={`https://github.com/${githubData.github_username}`} target="_blank"
                  style={{ fontSize: 12, color: 'var(--accent2)', textDecoration: 'none', fontWeight: 500 }}>
                  @{githubData.github_username} &rarr;
                </a>
              </div>
              <div style={{ display: 'flex', gap: '1.5rem', marginBottom: '1.25rem', flexWrap: 'wrap' }}>
                <div>
                  <p style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)', letterSpacing: '-0.02em' }}>{githubData.commits_90d}</p>
                  <p style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)', letterSpacing: '0.06em' }}>COMMITS / 90D</p>
                </div>
                {githubData.repos_count > 0 && (
                  <div>
                    <p style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)', letterSpacing: '-0.02em' }}>{githubData.repos_count}</p>
                    <p style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)', letterSpacing: '0.06em' }}>PUBLIC REPOS</p>
                  </div>
                )}
                {githubData.top_languages?.length > 0 && (
                  <div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                      {githubData.top_languages.slice(0, 4).map((lang: string) => (
                        <span key={lang} className="tag-skill" style={{ fontSize: 11 }}>{lang}</span>
                      ))}
                    </div>
                    <p style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)', letterSpacing: '0.06em', marginTop: 4 }}>TOP LANGUAGES</p>
                  </div>
                )}
              </div>
              {githubData.contribution_data && Object.keys(githubData.contribution_data).length > 0 && (
                <div>
                  <p style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)', letterSpacing: '0.06em', marginBottom: '0.5rem' }}>LAST 12 WEEKS</p>
                  <div style={{ display: 'flex', gap: 3, alignItems: 'flex-end', height: 28 }}>
                    {(() => {
                      const data = githubData.contribution_data as Record<string, number>
                      const weeks: Record<string, number> = {}
                      Object.entries(data).forEach(([date, count]) => {
                        const d = new Date(date)
                        d.setDate(d.getDate() - d.getDay())
                        const weekKey = d.toISOString().slice(0, 10)
                        weeks[weekKey] = (weeks[weekKey] || 0) + (count as number)
                      })
                      const sorted = Object.entries(weeks).sort((a, b) => a[0].localeCompare(b[0])).slice(-12)
                      const max = Math.max(...sorted.map(([, v]) => v), 1)
                      return sorted.map(([week, count]) => (
                        <div key={week} title={`${count} commits`} style={{
                          flex: 1, borderRadius: 3,
                          height: Math.max(3, (count / max) * 28),
                          background: count > 0 ? '#34d399' : 'var(--bg3)',
                          opacity: count > 0 ? 0.6 + (count / max) * 0.4 : 1,
                        }} />
                      ))
                    })()}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Projects */}
          {projects && projects.length > 0 && (
            <div className="fade-up" style={{ marginBottom: '1.5rem', animationDelay: '0.25s' }}>
              <p className="section-label">Projects</p>
              {projects.map((p: any) => (
                <div key={p.id} className="project-card">
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem', marginBottom: '0.75rem' }}>
                    <h3 style={{ fontSize: 17, fontWeight: 600, color: 'var(--text)', letterSpacing: '-0.02em' }}>{p.title}</h3>
                    {p.project_url && (
                      <a href={p.project_url} target="_blank" style={{ fontSize: 12, color: 'var(--accent2)', textDecoration: 'none', fontWeight: 500, whiteSpace: 'nowrap', padding: '0.25rem 0.65rem', border: '1px solid rgba(108,99,255,0.25)', borderRadius: 20 }}>View</a>
                    )}
                  </div>
                  {p.description && <p style={{ fontSize: 14, color: 'var(--text2)', lineHeight: 1.7, marginBottom: '1rem', fontWeight: 300 }}>{p.description}</p>}
                  {p.prompt_approach && (
                    <div className="how-claude-box">
                      <p style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent2)', letterSpacing: '0.08em', marginBottom: '0.4rem', fontFamily: 'var(--mono)' }}>HOW CLAUDE WAS USED</p>
                      <p style={{ fontSize: 14, color: 'var(--text2)', lineHeight: 1.6, fontWeight: 300 }}>{p.prompt_approach}</p>
                    </div>
                  )}
                  {p.outcome && (
                    <div className="outcome-bar">
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--green)', letterSpacing: '0.06em', fontFamily: 'var(--mono)' }}>OUTCOME</span>
                      <span style={{ fontSize: 14, color: 'var(--text)' }}>{p.outcome}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Proof of work — canonical section: L1-filtered receipts. The Build
              Feed block below renders ONLY as a fallback when this is empty, so
              the same build never appears twice (posts enrich into receipts). */}
          {receipts && receipts.length > 0 && (
            <div className="fade-up" style={{ marginBottom: '1.5rem', animationDelay: '0.28s' }}>
              <p className="section-label">Proof of work <span style={{ color: 'var(--text3)', fontWeight: 400 }}>({receipts.length})</span></p>
              {receipts.map((r: any) => (
                <a key={r.id} href={`/p/${r.slug}`} style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}>
                  <div className="card" style={{ padding: '1.25rem 1.5rem', marginBottom: '0.75rem' }}>
                    <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)', marginBottom: '0.4rem', letterSpacing: '-0.01em' }}>{r.title}</p>
                    {r.description && (
                      <p style={{ fontSize: 13, color: 'var(--text2)', lineHeight: 1.6, marginBottom: '0.5rem', fontWeight: 300 }}>
                        {r.description.length > 140 ? r.description.slice(0, 139) + '…' : r.description}
                      </p>
                    )}
                    {((Array.isArray(r.atlas_confirmed) && r.atlas_confirmed.length > 0) ||
                      (Array.isArray(r.atlas_inferred) && r.atlas_inferred.length > 0)) && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: '0.5rem' }}>
                        {(r.atlas_confirmed ?? []).map((roleId: string) => (
                          <span key={`c-${roleId}`} className="tag-claude">{roleId}</span>
                        ))}
                        {(r.atlas_inferred ?? [])
                          .filter((roleId: string) => !(r.atlas_confirmed ?? []).includes(roleId))
                          .map((roleId: string) => (
                            <span key={`i-${roleId}`} className="tag-claude" style={{ opacity: 0.55 }}>{roleId} · inferred</span>
                          ))}
                      </div>
                    )}
                  </div>
                </a>
              ))}
            </div>
          )}

          {/* Skills */}
          {(languages.length > 0 || frameworks.length > 0 || aiTools.length > 0 || otherLLMs.length > 0 || domains.length > 0) && (
            <div className="fade-up card" style={{ padding: '1.75rem', marginBottom: '1.5rem', animationDelay: '0.3s' }}>
              <p className="section-label">Skills and tools</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {[
                  { label: 'Languages', items: languages },
                  { label: 'Frameworks', items: frameworks },
                  { label: 'AI tools', items: aiTools },
                  { label: 'Other LLMs', items: otherLLMs },
                  { label: 'Domains', items: domains },
                ].filter(g => g.items.length > 0).map(({ label, items }) => (
                  <div key={label}>
                    <p style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 600, letterSpacing: '0.08em', marginBottom: '0.5rem', fontFamily: 'var(--mono)' }}>{label.toUpperCase()}</p>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {items.slice(0, 12).map((s: string) => <span key={s} className="tag-skill">{s}</span>)}
                      {items.length > 12 && <span className="tag-skill">+{items.length - 12} more</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Build Feed */}
          {/* Fallback: shown only when the builder has no receipts yet
              (unenriched / unlinked) — else the receipts above are canonical. */}
          {receipts.length === 0 && feedPosts && feedPosts.length > 0 && (
            <div className="fade-up" style={{ marginBottom: '1.5rem', animationDelay: '0.33s' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
                <p className="section-label" style={{ margin: 0 }}>Build Feed <span style={{ color: 'var(--text3)', fontWeight: 400 }}>({feedPosts.length})</span></p>
                <a href="/feed" style={{ fontSize: 12, color: 'var(--accent2)', textDecoration: 'none', fontWeight: 500 }}>View all →</a>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {feedPosts.map((post: any) => (
                  <a key={post.id} href={`/feed/${post.id}`} style={{ textDecoration: 'none' }}>
                    <div className="card" style={{ padding: '1.25rem', transition: 'border-color 0.2s' }}>
                      <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)', letterSpacing: '-0.01em', marginBottom: '0.4rem', lineHeight: 1.3 }}>
                        {post.title}
                        {post.url && <span style={{ color: 'var(--text3)', fontWeight: 400, fontSize: 13 }}> ↗</span>}
                      </p>
                      {post.outcome && (
                        <p style={{ fontSize: 13, color: 'var(--green)', fontWeight: 500, marginBottom: '0.3rem' }}>→ {post.outcome}</p>
                      )}
                      <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                        {post.tools_used && <span style={{ fontSize: 12, color: 'var(--text3)' }}>🛠 {post.tools_used}</span>}
                        {post.time_taken && <span style={{ fontSize: 12, color: 'var(--text3)' }}>⏱ {post.time_taken}</span>}
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Share */}
          <div className="fade-up card" style={{ padding: '1.75rem', marginBottom: '1.5rem', animationDelay: '0.35s' }}>
            <p className="section-label">Share this profile</p>
            <ShareButtons name={profile.full_name} url={profileUrl} role={profile.role || profile.primary_profession} verified={profile.verified} />
            <ProfileViewTracker username={profile.username} />
          </div>

          {/* Role-aware CTA */}
          {isOwner ? (
            <div className="fade-up" style={{ background: 'linear-gradient(135deg, rgba(108,99,255,0.15) 0%, rgba(167,139,250,0.08) 100%)', border: '1px solid rgba(108,99,255,0.25)', borderRadius: 16, padding: '2rem', textAlign: 'center', animationDelay: '0.4s' }}>
              <p style={{ fontSize: 13, color: 'var(--accent2)', fontWeight: 600, letterSpacing: '0.05em', marginBottom: '0.5rem', fontFamily: 'var(--mono)' }}>YOUR PROFILE</p>
              <p style={{ fontSize: 17, fontWeight: 600, color: 'var(--text)', marginBottom: '0.5rem', letterSpacing: '-0.02em' }}>This is how your profile looks to hirers.</p>
              <p style={{ fontSize: 14, color: 'var(--text2)', marginBottom: '1.25rem', fontWeight: 300 }}>Keep it current to get found.</p>
              <a href="/dashboard/edit" style={{ display: 'inline-block', padding: '0.7rem 1.5rem', background: 'var(--accent)', color: 'white', borderRadius: 20, fontSize: 14, fontWeight: 600, textDecoration: 'none' }}>
                Edit profile →
              </a>
            </div>
          ) : hasAccess ? (
            <div className="fade-up" style={{ background: 'linear-gradient(135deg, rgba(108,99,255,0.15) 0%, rgba(167,139,250,0.08) 100%)', border: '1px solid rgba(108,99,255,0.25)', borderRadius: 16, padding: '2rem', textAlign: 'center', animationDelay: '0.4s' }}>
              <p style={{ fontSize: 13, color: 'var(--accent2)', fontWeight: 600, letterSpacing: '0.05em', marginBottom: '0.5rem', fontFamily: 'var(--mono)' }}>READY TO HIRE?</p>
              <p style={{ fontSize: 17, fontWeight: 600, color: 'var(--text)', marginBottom: '0.5rem', letterSpacing: '-0.02em' }}>
                Contact {profile.full_name.split(' ')[0]}
              </p>
              <p style={{ fontSize: 14, color: 'var(--text2)', marginBottom: '1.25rem', fontWeight: 300 }}>
                Send them a message directly via email.
              </p>
              
              <MessageButton profileId={profile.id} username={profile.username} label={`Message ${profile.full_name.split(' ')[0]}`} />
            </div>
          ) : !resolvedUser ? (
            <div className="fade-up" style={{ background: 'linear-gradient(135deg, rgba(108,99,255,0.15) 0%, rgba(167,139,250,0.08) 100%)', border: '1px solid rgba(108,99,255,0.25)', borderRadius: 16, padding: '2rem', textAlign: 'center', animationDelay: '0.4s' }}>
              <p style={{ fontSize: 13, color: 'var(--accent2)', fontWeight: 600, letterSpacing: '0.05em', marginBottom: '0.5rem', fontFamily: 'var(--mono)' }}>FOR HIRERS</p>
              <p style={{ fontSize: 17, fontWeight: 600, color: 'var(--text)', marginBottom: '0.5rem', letterSpacing: '-0.02em' }}>Looking to hire AI-native talent?</p>
              <p style={{ fontSize: 14, color: 'var(--text2)', marginBottom: '1.25rem', fontWeight: 300 }}>Access our full verified builder directory and contact candidates directly.</p>
              <a href="/hirers#pricing" style={{ display: 'inline-block', padding: '0.7rem 1.5rem', background: 'var(--accent)', color: 'white', borderRadius: 20, fontSize: 14, fontWeight: 600, textDecoration: 'none' }}>
                Get full access
              </a>
            </div>
          ) : (
            <div className="fade-up" style={{ background: 'linear-gradient(135deg, rgba(108,99,255,0.15) 0%, rgba(167,139,250,0.08) 100%)', border: '1px solid rgba(108,99,255,0.25)', borderRadius: 16, padding: '2rem', textAlign: 'center', animationDelay: '0.4s' }}>
              <p style={{ fontSize: 13, color: 'var(--accent2)', fontWeight: 600, letterSpacing: '0.05em', marginBottom: '0.5rem', fontFamily: 'var(--mono)' }}>FOR HIRERS</p>
              <p style={{ fontSize: 17, fontWeight: 600, color: 'var(--text)', marginBottom: '0.5rem', letterSpacing: '-0.02em' }}>Subscribe to message {profile.full_name.split(' ')[0]}</p>
              <p style={{ fontSize: 14, color: 'var(--text2)', marginBottom: '1.25rem', fontWeight: 300 }}>Full access to the verified builder directory + direct messaging — $199/month.</p>
              <a href="/hirers#pricing" style={{ display: 'inline-block', padding: '0.7rem 1.5rem', background: 'var(--accent)', color: 'white', borderRadius: 20, fontSize: 14, fontWeight: 600, textDecoration: 'none' }}>
                Get full access
              </a>
            </div>
          )}

        </div>
      </div>
    </>
  )
}
