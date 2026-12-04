'use server'

/**
 * Server actions for the /paste flow.
 *
 * `createPasteDraft` runs the Atlas classifier (server-only — uses
 * ANTHROPIC_API_KEY) against analyzer output, then stashes the combined
 * draft in Upstash Redis and returns a draft_id the client can navigate to.
 *
 * The Atlas classifier is intentionally kept server-side (no public route);
 * the action is the only callable surface. Per STEP_5_PASTE_UI_SPEC §4
 * "Option 1 — Server action in /paste".
 */

import { redirect } from 'next/navigation'
import { headers } from 'next/headers'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { classifyAtlasRoles, type AtlasClassifierResult } from '@/services/atlas-classifier'
import { stashDraft } from '@/lib/paste/draft'
import { analyzePastedUrl, type AnalyzeResponse } from '@/lib/paste/analyzer'
import { classifyUrl, validateUrl, InvalidUrlError, type ClassifyResult } from '@/lib/paste/classifier'
import { isRegionBlocked, REGION_BLOCKED_MESSAGE } from '@/lib/geo/region-gate'

export interface CreatePasteDraftInput {
  url: string
  classify: Omit<ClassifyResult, 'cache_hit'>
  analyze: AnalyzeResponse
}

export type CreatePasteDraftResult =
  | { draft_id: string; atlas: AtlasClassifierResult }
  | { blocked: true; message: string }

export async function createPasteDraft(
  input: CreatePasteDraftInput,
): Promise<CreatePasteDraftResult> {
  // Region gate runs before auth and before any Claude call.
  if (isRegionBlocked(await headers())) {
    return { blocked: true, message: REGION_BLOCKED_MESSAGE }
  }

  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    redirect(`/login?return_to=${encodeURIComponent('/paste')}&pasted_url=${encodeURIComponent(input.url)}`)
  }

  // The stored draft is what /api/paste/publish trusts for the verification
  // level and inferred roles, so classify + analyze are re-run here on the
  // server. The client's copies (input.classify / input.analyze) only drive
  // the UI preview and are not stored.
  let parsedUrl: URL
  try {
    parsedUrl = validateUrl(input.url)
  } catch (e) {
    if (e instanceof InvalidUrlError) return { blocked: true, message: e.reason }
    throw e
  }
  const { cache_hit: _cacheHit, ...classify } = await classifyUrl(parsedUrl)
  void _cacheHit
  const analyze = await analyzePastedUrl({
    url: parsedUrl,
    source: classify.source,
    classifierMetadata: classify.metadata,
  })

  const atlas = await classifyAtlasRoles({
    event_type: classify.event_type_candidate,
    title: analyze.title_draft,
    description: analyze.description_draft,
    artifacts: analyze.artifacts,
    stack: analyze.stack,
    capabilities: analyze.capabilities,
  })

  const draft_id = await stashDraft({
    url: parsedUrl.toString(),
    user_id: user.id,
    classify,
    analyze,
    atlas,
    created_at: new Date().toISOString(),
  })

  return { draft_id, atlas }
}
