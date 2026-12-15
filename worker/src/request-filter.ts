/**
 * A request that no route or Django view can answer still makes Django resolve the
 * URL, load the session and possibly query the database before it returns a 404
 * or 400. A bucket miss on a route with an originPath is also forwarded to Django.
 * This filter therefore runs before every route, including those served from the
 * bucket, and rejects requests that cannot succeed.
 *
 * Refusals that concern the path are plain 404s, indistinguishable from a genuine
 * miss, so a scanner learns nothing from the difference.
 */

const MAX_PATH_LENGTH = 512
const MAX_PATH_SEGMENTS = 10
const MAX_QUERY_LENGTH = 2000

/** Writes to the API are small JSON documents; this is far past any real one. */
const MAX_BODY_BYTES = 1024 * 1024

/**
 * Space is here because `/api/reef/ratings/RFC%209110/` is a document id Django
 * accepts. Tested against the decoded path, so percent-encoded junk is caught too.
 */
const ALLOWED_PATH_CHARACTERS = /^[A-Za-z0-9._\- /]*$/

export const isBogusPath = (rawPathname: string): boolean => {
  if (rawPathname.length > MAX_PATH_LENGTH) {
    return true
  }

  let pathname: string
  try {
    pathname = decodeURIComponent(rawPathname)
  } catch {
    return true // malformed percent-encoding
  }

  if (!ALLOWED_PATH_CHARACTERS.test(pathname) || pathname.includes('//')) {
    return true
  }

  const segments = pathname.split('/').filter(Boolean)
  if (segments.length > MAX_PATH_SEGMENTS) {
    return true
  }

  return segments.some((segment) => segment === '.' || segment === '..')
}

const GET = ['GET', 'HEAD']
const LIST_CREATE = ['GET', 'HEAD', 'POST']
const RETRIEVE_UPDATE_DESTROY = ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE']
const PAGES = ['GET', 'HEAD', 'POST']

/** What Django's `slug` path converter matches. */
const SLUG = '[-a-zA-Z0-9_]{1,100}'
const INTEGER = '[0-9]{1,10}'
/** What Django's `uuid` path converter matches. */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/**
 * The shape `normalize_doc_id` accepts (reef/docids.py): an optional series, any
 * run of separators, then digits. Looser than the canonical form on purpose, since
 * Django canonicalises `9110`, `RFC 9110` and `rfc0009110` to the same document.
 */
const DOC_ID = '(?:(?:rfc|bcp|std|fyi)[ _-]*)?0*[0-9]+'

type Route = { pattern: RegExp; methods: string[] }

const route = (pattern: string, methods: string[]): Route => ({
  pattern: new RegExp(`^${pattern}/?$`, 'i'),
  methods
})

/** Case-sensitive, for the converters that are: Django's `uuid` and `slug` rules. */
const exactRoute = (pattern: string, methods: string[]): Route => ({
  pattern: new RegExp(`^${pattern}/?$`),
  methods
})

/**
 * Every path Django has a view for, and the methods each implements. Anything not
 * listed is answered here with a 404, and a listed path with another method with a
 * 405. OPTIONS is added to the `/api/reef/` ones in `allowedMethods`, since the CORS
 * middleware answers preflights.
 *
 * Adding a URL, or a method to a view, in Django means adding it here too.
 *
 * Django admin's own pages (`/admin/<app>/<model>/...`) are one open-ended family,
 * so they are matched as a prefix and left to the shape checks in `isBogusPath`.
 */
const ROUTES: Route[] = [
  route('/health', GET),
  route('/static/.+', GET),

  route('/oidc/(?:authenticate|callback|logout)', PAGES),

  route('/admin(?:/.*)?', PAGES),

  route('/api/reef/schema', GET),
  route('/api/reef/schema/swagger-ui', GET),
  route('/api/reef/surveys', LIST_CREATE),
  route('/api/reef/surveys/open', GET),
  route(`/api/reef/surveys/${INTEGER}`, RETRIEVE_UPDATE_DESTROY),
  route(`/api/reef/surveys/${INTEGER}/results`, GET),
  exactRoute(`/api/reef/surveys/${SLUG}/definition`, GET),
  exactRoute(`/api/reef/surveys/${SLUG}/responses`, ['POST']),
  route(`/api/reef/ratings/${DOC_ID}`, ['GET', 'HEAD', 'PUT', 'DELETE']),
  route('/api/reef/popularity', GET),
  route('/api/reef/stats', GET),
  route('/api/reef/sets', LIST_CREATE),
  exactRoute(`/api/reef/sets/${UUID}`, RETRIEVE_UPDATE_DESTROY),
  exactRoute(`/api/reef/sets/${UUID}/order`, ['PUT']),
  exactRoute(`/api/reef/sets/${UUID}/documents/${DOC_ID}`, ['PUT', 'DELETE']),
  route('/api/reef/subjects', GET),
  exactRoute(`/api/reef/subjects/${SLUG}`, GET),
  route('/api/reef/subscriptions', LIST_CREATE),
  route(`/api/reef/subscriptions/${INTEGER}`, ['DELETE']),
  route('/api/reef/notifications', GET),
  route('/api/reef/notifications/read', ['PUT']),
  route(`/api/reef/notifications/${INTEGER}/read`, ['POST']),
  route('/api/reef/digest-preference', ['GET', 'HEAD', 'PUT', 'PATCH']),
  route('/api/reef/me/documents', GET),
  route('/api/reef/me/ratings', GET),

  // The precomputed files, which the routes in `index.ts` serve from the bucket
  // and fall back to Django for. The shapes are those routes' own.
  route('/api/v1/stats\\.json', GET),
  route('/api/v1/popularity\\.json', GET),
  route('/api/v1/subjects\\.json', GET),
  exactRoute(`/api/v1/subjects/${SLUG}\\.json`, GET),
  route('/api/v1/surveys/open\\.json', GET),
  route('/api/v1/surveys/published\\.json', GET),
  exactRoute(`/api/v1/surveys/${SLUG}/definition\\.json`, GET),
  route(`/api/v1/ratings/${DOC_ID}\\.json`, GET),

  // The legacy survey link redirected in `runner.ts`.
  route('/s', GET)
]

const API_PREFIX = '/api/reef/'

const matchRoute = (pathname: string): Route | undefined => ROUTES.find(({ pattern }) => pattern.test(pathname))

/** Undefined when the path is not one Django serves. */
export const allowedMethods = (decodedPathname: string): string[] | undefined => {
  const found = matchRoute(decodedPathname)
  if (!found) {
    return undefined
  }
  return decodedPathname.startsWith(API_PREFIX) ? [...found.methods, 'OPTIONS'] : found.methods
}

/** What the filter reads, so a caller needs no more than this. */
type FilteredRequest = Pick<Request, 'url' | 'method' | 'headers' | 'body'>

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH'])

const textResponse = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain;charset=utf-8', ...headers } })

export const notFoundResponse = (): Response => textResponse(404, '404 - Not found')

/**
 * What is wrong with a write's body, judged from its headers alone: nothing is
 * read, so a refusal costs no more than the headers did.
 *
 * Only `/api/reef/` is held to JSON. The admin and survey builder post HTML forms.
 */
const bodyProblem = (req: FilteredRequest, decodedPathname: string): Response | undefined => {
  if (!WRITE_METHODS.has(req.method)) {
    return undefined
  }

  const contentLength = req.headers.get('content-length')
  if (contentLength === null) {
    // No length on a request that has a body means chunked, which can't be sized up front.
    return req.body === null ? undefined : textResponse(411, '411 - Length required')
  }

  const length = Number(contentLength)
  if (!Number.isInteger(length) || length < 0) {
    return textResponse(400, '400 - Bad request')
  }
  if (length > MAX_BODY_BYTES) {
    return textResponse(413, '413 - Payload too large')
  }

  if (length > 0 && decodedPathname.startsWith(API_PREFIX)) {
    const mediaType = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (mediaType !== 'application/json') {
      return textResponse(415, '415 - Unsupported media type')
    }
  }
}

/**
 * The gate every request passes before any route, or Django, sees it. In order:
 * path shape, whether Django has the path, whether it takes the method, the size
 * of the query, and the headers of a write.
 */
export const rejectUnacceptableRequests = (req: FilteredRequest): Response | undefined => {
  const url = new URL(req.url)
  if (isBogusPath(url.pathname)) {
    return notFoundResponse()
  }

  const pathname = decodeURIComponent(url.pathname)
  const methods = allowedMethods(pathname)
  if (!methods) {
    return notFoundResponse()
  }

  if (!methods.includes(req.method)) {
    return textResponse(405, '405 - Method not allowed', { Allow: methods.join(', ') })
  }

  if (url.search.length > MAX_QUERY_LENGTH) {
    return textResponse(414, '414 - URI too long')
  }

  return bodyProblem(req, pathname)
}
