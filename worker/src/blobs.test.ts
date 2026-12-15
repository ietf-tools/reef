import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import wranglerConfig from '../wrangler.jsonc?raw'
import { corsOrigin, etagMatches, serveBlob } from './blobs'

describe('etagMatches', () => {
  it('matches an identical strong etag', () => {
    expect(etagMatches('"abc123"', '"abc123"')).toBe(true)
  })

  it('matches a weak If-None-Match against a strong stored etag', () => {
    expect(etagMatches('W/"abc123"', '"abc123"')).toBe(true)
  })

  it('matches any entry in a comma-separated list', () => {
    expect(etagMatches('"nope", "abc123"', '"abc123"')).toBe(true)
  })

  it('matches a wildcard', () => {
    expect(etagMatches('*', '"abc123"')).toBe(true)
  })

  it('rejects a different etag', () => {
    expect(etagMatches('"xyz789"', '"abc123"')).toBe(false)
  })

  it('rejects a missing header', () => {
    expect(etagMatches(null, '"abc123"')).toBe(false)
  })
})

describe('corsOrigin', () => {
  const env = {
    REEF_BUCKET: {} as R2Bucket,
    ALLOWED_ORIGINS: 'https://www.rfc-editor.org, https://foo.example'
  }

  it('echoes back an allowed origin', () => {
    const req = {
      headers: new Headers({ origin: 'https://www.rfc-editor.org' })
    } as unknown as Request
    expect(corsOrigin(req, env)).toBe('https://www.rfc-editor.org')
  })

  it('refuses an origin not on the list', () => {
    const req = { headers: new Headers({ origin: 'https://evil.example' }) } as unknown as Request
    expect(corsOrigin(req, env)).toBeUndefined()
  })

  it('returns undefined for a same-origin request with no Origin header', () => {
    const req = { headers: new Headers() } as unknown as Request
    expect(corsOrigin(req, env)).toBeUndefined()
  })
})

describe('deployed CORS allow-lists', () => {
  /**
   * wrangler.jsonc is JSONC, which no runtime here parses; TypeScript's own
   * config reader does, and it is already a dependency.
   */
  const envVars = (name: string): string => {
    const { config } = ts.parseConfigFileTextToJson('wrangler.jsonc', wranglerConfig)
    return config.env[name].vars.ALLOWED_ORIGINS
  }

  it("lets Red's dev server read staging's bucket", () => {
    const req = { headers: new Headers({ origin: 'http://localhost:3000' }) } as unknown as Request
    const env = { REEF_BUCKET: {} as R2Bucket, ALLOWED_ORIGINS: envVars('staging') }
    expect(corsOrigin(req, env)).toBe('http://localhost:3000')
  })

  it("does not let it read production's", () => {
    const req = { headers: new Headers({ origin: 'http://localhost:3000' }) } as unknown as Request
    const env = { REEF_BUCKET: {} as R2Bucket, ALLOWED_ORIGINS: envVars('production') }
    expect(corsOrigin(req, env)).toBeUndefined()
  })

  it('still serves each environment its own site', () => {
    const origin = (name: string, value: string) =>
      corsOrigin({ headers: new Headers({ origin: value }) }, { ALLOWED_ORIGINS: envVars(name) })
    expect(origin('staging', 'https://www.staging.rfc-editor.org')).toBe('https://www.staging.rfc-editor.org')
    expect(origin('production', 'https://www.rfc-editor.org')).toBe('https://www.rfc-editor.org')
  })
})

describe('serveBlob', () => {
  // Stands in for the platform's R2ObjectBody, which can't be constructed here.
  const object = { body: 'x', httpEtag: '"abc"', writeHttpMetadata: () => {} } as unknown as R2ObjectBody
  const REEF_BUCKET = { get: async () => object } as unknown as R2Bucket
  const serve = (origin?: string) =>
    serveBlob(
      new Request('https://surveys.rfc-editor.org/api/v1/stats.json', { headers: origin ? { origin } : {} }),
      { REEF_BUCKET, ALLOWED_ORIGINS: 'https://www.rfc-editor.org' },
      'stats.json'
    )

  it('varies on Origin even when the caller sent none', async () => {
    expect((await serve())?.headers.get('vary')).toBe('Origin')
  })

  it('varies on Origin when the origin is refused, without allowing it', async () => {
    const response = await serve('https://evil.example')
    expect(response?.headers.get('vary')).toBe('Origin')
    expect(response?.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('allows an allowed origin', async () => {
    expect((await serve('https://www.rfc-editor.org'))?.headers.get('access-control-allow-origin')).toBe(
      'https://www.rfc-editor.org'
    )
  })
})
