/**
 * Headers a client can send to change what Django believes about the request.
 * None has a legitimate sender in front of this worker, and Django is configured
 * to trust at least one of them (`SECURE_PROXY_SSL_HEADER`).
 */
const UNTRUSTED_HEADERS = [
  'x-forwarded-host',
  'x-forwarded-server',
  'x-forwarded-prefix',
  'x-original-url',
  'x-rewrite-url',
  'x-http-method-override'
]

/**
 * The request as Django should see it. `X-Forwarded-Proto` is set from the scheme
 * the client actually used rather than passed through, because Django reads it to
 * decide whether a request was secure.
 */
export const toOriginRequest = (req: Request): Request => {
  const forwarded = new Request(req)
  for (const header of UNTRUSTED_HEADERS) {
    forwarded.headers.delete(header)
  }
  forwarded.headers.set('x-forwarded-proto', new URL(req.url).protocol.replace(':', ''))
  return forwarded
}

export const unavailableResponse = (): Response =>
  new Response('502 - Bad gateway', {
    status: 502,
    headers: { 'Content-Type': 'text/plain;charset=utf-8', 'Cache-Control': 'no-store' }
  })
