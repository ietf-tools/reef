// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { allowedMethods, isBogusPath, rejectUnacceptableRequests } from './request-filter'

const check = (path: string, init: RequestInit & { duplex?: string } = {}) =>
  rejectUnacceptableRequests(new Request(`https://surveys.rfc-editor.org${path}`, init))

/** Inbound requests carry a Content-Length, which `Request` only adds when sending. */
const withLength = (body: string, headers: Record<string, string>) => ({
  method: 'POST',
  body,
  headers: { 'content-length': String(Buffer.byteLength(body)), ...headers }
})

const json = (body: string, headers: Record<string, string> = {}) =>
  withLength(body, { 'content-type': 'application/json', ...headers })

describe('isBogusPath', () => {
  it.each([
    '/api/reef/ratings/rfc9110>/',
    '/api/reef/ratings/%ZZ/',
    '/api/reef//stats/',
    '/api/reef/%2e%2e/admin/',
    '/admin/%00',
    `/${'a'.repeat(600)}`,
    `/${Array.from({ length: 20 }, (_, index) => `s${index}`).join('/')}`
  ])('refuses %s', (path) => {
    expect(isBogusPath(path)).toBe(true)
  })

  it('accepts a document id with an encoded space', () => {
    expect(isBogusPath('/api/reef/ratings/RFC%209110/')).toBe(false)
  })
})

describe('known paths', () => {
  it.each([
    '/health/',
    '/health',
    '/static/admin/css/base.css',
    '/oidc/authenticate/',
    '/oidc/callback/?code=x&state=y',
    '/admin/',
    '/admin/login/',
    '/admin/survey-builder/results/12/export.csv',
    '/admin/surveys/survey/3/change/',
    '/api/reef/schema/',
    '/api/reef/surveys/open/',
    '/api/reef/surveys/12/',
    '/api/reef/surveys/feedback-2026/definition/',
    '/api/reef/ratings/rfc9110/',
    '/api/reef/ratings/9110/',
    '/api/reef/ratings/RFC%209110/',
    '/api/reef/ratings/bcp_0047/',
    '/api/reef/subjects/routing/',
    '/api/reef/stats/?doc=rfc1&doc=rfc2',
    '/api/v1/stats.json',
    '/api/v1/subjects/routing.json',
    '/api/v1/surveys/feedback-2026/definition.json',
    '/api/v1/ratings/rfc9110.json',
    '/api/v1/ratings/9110.json',
    '/s?slug=feedback-2026'
  ])('forwards %s', (path) => {
    expect(check(path)).toBeUndefined()
  })

  it('forwards the methods the views implement', () => {
    expect(check('/api/reef/notifications/4/read/', { method: 'POST' })).toBeUndefined()
    expect(check('/api/reef/notifications/read/', { method: 'PUT' })).toBeUndefined()
    expect(
      check('/api/reef/sets/2b8f7a60-0b6a-4a52-9d57-5d2b3c1a9a10/documents/rfc9110/', { method: 'DELETE' })
    ).toBeUndefined()
  })

  it.each([
    '/wp-login.php',
    '/.env',
    '/api/reef/',
    '/api/reef/unknown/',
    '/api/reef/ratings/zzz/',
    '/api/reef/ratings/rfc/',
    '/api/reef/surveys/abc/',
    '/api/reef/sets/not-a-uuid/',
    '/api/reef/surveys/feedback 2026/definition/',
    '/oidc/',
    '/oidc/other/',
    '/administrator/',
    '/api/v1/ratings/zzz.json',
    '/api/v1/surveys/a b/definition.json',
    '/api/v1/unknown.json',
    '/healthz'
  ])('answers %s with a 404', async (path) => {
    expect((await check(path))?.status).toBe(404)
  })
})

describe('methods', () => {
  it('refuses a method the view does not implement, naming those it does', async () => {
    const response = check('/api/reef/ratings/rfc9110/', json('{}'))
    expect(response?.status).toBe(405)
    expect(response?.headers.get('allow')).toBe('GET, HEAD, PUT, DELETE, OPTIONS')
  })

  it.each(['TRACE', 'PROPFIND', 'CONNECT'])('refuses %s', (method) => {
    // Request rejects CONNECT and TRACE, so the filter only needs to see the method.
    const request = {
      url: 'https://surveys.rfc-editor.org/api/reef/stats/',
      method,
      headers: new Headers(),
      body: null
    }
    expect(rejectUnacceptableRequests(request)?.status).toBe(405)
  })

  it('lets a CORS preflight reach the API', () => {
    expect(check('/api/reef/ratings/rfc9110/', { method: 'OPTIONS' })).toBeUndefined()
  })

  it('does not add OPTIONS outside the API', () => {
    expect(allowedMethods('/static/app.css')).toEqual(['GET', 'HEAD'])
  })

  it('takes POST on the survey response endpoint only', () => {
    expect(check('/api/reef/surveys/feedback/responses/', json('{}'))).toBeUndefined()
    expect(check('/api/reef/surveys/feedback/responses/')?.status).toBe(405)
  })

  it('refuses a write to a precomputed file', () => {
    expect(check('/api/v1/stats.json', json('{}'))?.status).toBe(405)
  })
})

describe('request size and shape', () => {
  it('refuses a body over the cap', () => {
    const response = check('/api/reef/ratings/rfc9110/', {
      ...json('{}', { 'content-length': String(2 * 1024 * 1024) }),
      method: 'PUT'
    })
    expect(response?.status).toBe(413)
  })

  it('refuses a nonsense content length', () => {
    const response = check('/api/reef/ratings/rfc9110/', { ...json('{}', { 'content-length': 'abc' }), method: 'PUT' })
    expect(response?.status).toBe(400)
  })

  it('refuses a body that is not JSON on the API', () => {
    const response = check('/api/reef/ratings/rfc9110/', {
      ...withLength('value=5', { 'content-type': 'application/x-www-form-urlencoded' }),
      method: 'PUT'
    })
    expect(response?.status).toBe(415)
  })

  it('accepts JSON with a charset', () => {
    const response = check('/api/reef/ratings/rfc9110/', {
      ...json('{}', { 'content-type': 'application/json; charset=utf-8' }),
      method: 'PUT'
    })
    expect(response).toBeUndefined()
  })

  it('lets a write with no body through', () => {
    expect(check('/api/reef/notifications/4/read/', { method: 'POST' })).toBeUndefined()
  })

  it('does not hold the admin to JSON', () => {
    const response = check(
      '/admin/survey-builder/surveys/new/',
      withLength('title=x', { 'content-type': 'application/x-www-form-urlencoded' })
    )
    expect(response).toBeUndefined()
  })

  it('refuses a very long query string', () => {
    expect(check(`/api/reef/stats/?doc=${'1'.repeat(3000)}`)?.status).toBe(414)
  })
})
