const CONTENT_TYPE = 'application/json;charset=utf-8'

/** The opaque part of an ETag, ie the value with any `W/` weakness prefix removed. */
const opaqueTag = (etag: string) => etag.trim().replace(/^W\//, '')

/**
 * Does an `If-None-Match` value match the ETag we'd serve? Comparison is weak
 * (RFC 9110 §8.8.3.2), which is what `If-None-Match` requires.
 */
export const etagMatches = (ifNoneMatch: string | null, etag: string): boolean => {
  if (!ifNoneMatch) {
    return false
  }
  const candidates = ifNoneMatch.split(',').map((candidate) => candidate.trim())
  return candidates.includes('*') || candidates.map(opaqueTag).includes(opaqueTag(etag))
}

/**
 * Mirrors Django's CORS policy for `/api/reef/*` (reef/settings/base.py,
 * CORS_URLS_REGEX): a fixed allow-list, no credentials, never a wildcard.
 * Needed here because a bucket hit never reaches Django's own CORS middleware.
 */
export const corsOrigin = (req: Pick<Request, 'headers'>, env: Pick<Env, 'ALLOWED_ORIGINS'>): string | undefined => {
  const origin = req.headers.get('origin')
  if (!origin) {
    return undefined
  }
  const allowed = env.ALLOWED_ORIGINS.split(',').map((entry) => entry.trim())
  return allowed.includes(origin) ? origin : undefined
}

/**
 * A precomputed file is the anonymous response of its endpoint, so the live
 * fallback must be too: with the caller's credentials Django would answer
 * per-user, and a hit and a miss on the same URL would differ in content.
 */
export const anonymousRequest = (url: URL, req: Request): Request => {
  const anonymous = new Request(url, req)
  anonymous.headers.delete('cookie')
  anonymous.headers.delete('authorization')
  return anonymous
}

/**
 * Serve one precomputed JSON object out of R2.
 *
 * On a bucket miss -- the precomputer might not have run yet, or (for a key
 * with no originPath) there is no live endpoint that could ever answer it --
 * originPath is where Django actually serves this content: this worker's own
 * `/api/v1/*` is not a path Django knows, so the fallback request is rewritten
 * to it rather than forwarded verbatim. Without an originPath the request
 * falls through (undefined) to the router's catch-all, which forwards it
 * unrewritten and lets Django's own 404 stand.
 */
export async function serveBlob(
  req: Request,
  env: Pick<Env, 'REEF_BUCKET' | 'ALLOWED_ORIGINS'>,
  key: string,
  originPath?: string
): Promise<Response | undefined> {
  const object = await env.REEF_BUCKET.get(key)
  if (!object) {
    if (!originPath) {
      return undefined
    }
    const url = new URL(req.url)
    url.pathname = originPath
    return fetch(anonymousRequest(url, req))
  }

  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set('etag', object.httpEtag)
  headers.set('Content-Type', CONTENT_TYPE)

  // Always, not only when the origin is allowed: a cache must not hand a response
  // without Access-Control-Allow-Origin to an origin that would have been given one.
  headers.append('Vary', 'Origin')
  const allowedOrigin = corsOrigin(req, env)
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin)
  }

  if (etagMatches(req.headers.get('if-none-match'), object.httpEtag)) {
    return new Response(null, { status: 304, headers })
  }

  return new Response(object.body, { headers })
}
