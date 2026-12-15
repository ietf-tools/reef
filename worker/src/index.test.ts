// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from './index'

const ctx = {} as ExecutionContext

const envWith = (get: () => Promise<unknown>) =>
  ({
    REEF_BUCKET: { get },
    ALLOWED_ORIGINS: 'https://www.rfc-editor.org',
    RED_ORIGIN: 'https://www.rfc-editor.org'
  }) as unknown as Env

const object = {
  body: 'payload',
  httpEtag: '"abc"',
  writeHttpMetadata: () => {}
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('worker entrypoint', () => {
  it('serves HEAD from the bucket like GET, without a body', async () => {
    const response = await worker.fetch(
      new Request('https://surveys.rfc-editor.org/api/v1/stats.json', { method: 'HEAD' }),
      envWith(async () => object),
      ctx
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('etag')).toBe('"abc"')
    expect(await response.text()).toBe('')
  })

  it('answers a bucket failure with a 502 instead of throwing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await worker.fetch(
      new Request('https://surveys.rfc-editor.org/api/v1/stats.json'),
      envWith(async () => {
        throw new Error('R2 unavailable')
      }),
      ctx
    )
    expect(response.status).toBe(502)
  })

  it('answers an unreachable origin with a 502 instead of throwing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', async () => {
      throw new Error('tunnel down')
    })
    const response = await worker.fetch(
      new Request('https://surveys.rfc-editor.org/api/reef/stats/'),
      envWith(async () => null),
      ctx
    )
    expect(response.status).toBe(502)
  })

  it('never reaches Django for a path it has no view for', async () => {
    const origin = vi.fn()
    vi.stubGlobal('fetch', origin)
    const response = await worker.fetch(
      new Request('https://surveys.rfc-editor.org/wp-login.php'),
      envWith(async () => null),
      ctx
    )
    expect(response.status).toBe(404)
    expect(origin).not.toHaveBeenCalled()
  })

  it('strips credentials from the live fallback of a precomputed file', async () => {
    const origin = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', origin)
    await worker.fetch(
      new Request('https://surveys.rfc-editor.org/api/v1/ratings/rfc9110.json', {
        headers: { cookie: 'sessionid=1', authorization: 'Bearer abc' }
      }),
      envWith(async () => null),
      ctx
    )
    const [request] = origin.mock.calls[0] as unknown as [Request]
    expect(new URL(request.url).pathname).toBe('/api/reef/ratings/rfc9110/')
    expect(request.headers.get('cookie')).toBeNull()
    expect(request.headers.get('authorization')).toBeNull()
  })
})
