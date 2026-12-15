// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { toOriginRequest, unavailableResponse } from './origin'

describe('toOriginRequest', () => {
  const forward = (headers: Record<string, string>) =>
    toOriginRequest(new Request('https://surveys.rfc-editor.org/api/reef/stats/', { headers }))

  it('drops headers that would change what Django believes about the request', () => {
    const request = forward({
      'x-forwarded-host': 'evil.example',
      'x-original-url': '/admin/',
      'x-http-method-override': 'DELETE'
    })
    expect(request.headers.get('x-forwarded-host')).toBeNull()
    expect(request.headers.get('x-original-url')).toBeNull()
    expect(request.headers.get('x-http-method-override')).toBeNull()
  })

  it('states the scheme the client used, whatever it claimed', () => {
    expect(forward({ 'x-forwarded-proto': 'http' }).headers.get('x-forwarded-proto')).toBe('https')
  })

  it('keeps credentials, which the endpoints Django serves live need', () => {
    const request = forward({ authorization: 'Bearer abc', cookie: 'sessionid=1' })
    expect(request.headers.get('authorization')).toBe('Bearer abc')
    expect(request.headers.get('cookie')).toBe('sessionid=1')
  })
})

describe('unavailableResponse', () => {
  it('is an uncacheable 502', () => {
    const response = unavailableResponse()
    expect(response.status).toBe(502)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})
