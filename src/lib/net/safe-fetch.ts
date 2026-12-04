import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { Agent, fetch as undiciFetch } from 'undici'

// Server-side fetch for URLs that come from users (pasted links, profile URLs,
// avatar URLs). Every hop must be https on the default port, every address the
// host resolves to must be public, and the connection is pinned to the address
// that was checked, so a DNS answer cannot change between check and connect.
// Redirects are followed manually (max 3), re-checking each target. Bodies are
// capped and requests time out.

export class UnsafeUrlError extends Error {}

export type SafeResponse = Response & { finalUrl: string }

export interface SafeFetchOptions {
  timeoutMs?: number
  maxRedirects?: number
  /** Bytes kept from the body; anything beyond is dropped. */
  maxBytes?: number
}

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304])

function v4Parts(ip: string): number[] {
  return ip.split('.').map(Number)
}

function isPublicV4(ip: string): boolean {
  const [a, b, c] = v4Parts(ip)
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 100 && b >= 64 && b <= 127) return false // CGNAT
  if (a === 169 && b === 254) return false // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (a === 198 && b === 51 && c === 100) return false
  if (a === 203 && b === 0 && c === 113) return false
  if (a >= 224) return false // multicast, reserved, broadcast
  return true
}

function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase()
  const pct = s.indexOf('%')
  if (pct >= 0) s = s.slice(0, pct)
  // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4)
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (m) {
    const [a, b, c, d] = v4Parts(m[2])
    s = m[1] + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16)
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map(g => parseInt(g, 16))
  if (groups.length !== 8 || groups.some(g => Number.isNaN(g))) return null
  return groups
}

function isPublicV6(ip: string): boolean {
  const g = expandV6(ip)
  if (!g) return false
  if (g.every(x => x === 0)) return false // ::
  if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return false // ::1
  const embeddedV4 = () => `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) return isPublicV4(embeddedV4()) // mapped
  if (g[0] === 0x64 && g[1] === 0xff9b) return isPublicV4(embeddedV4()) // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return false // unique local
  if ((g[0] & 0xffc0) === 0xfe80) return false // link-local
  if ((g[0] & 0xff00) === 0xff00) return false // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false // documentation
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false // discard
  return true
}

export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) return isPublicV4(ip)
  if (v === 6) return isPublicV6(ip)
  return false
}

/** Throws UnsafeUrlError unless the URL is https on port 443 with public addresses only. */
export async function resolveSafeUrl(input: string | URL): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  let url: URL
  try {
    url = new URL(String(input))
  } catch {
    throw new UnsafeUrlError('URL is not parseable')
  }
  if (url.protocol !== 'https:') throw new UnsafeUrlError('URL must use https')
  if (url.username || url.password) throw new UnsafeUrlError('URL must not contain credentials')
  if (url.port && url.port !== '443') throw new UnsafeUrlError('URL must use the default port')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new UnsafeUrlError('URL host is not public')
  }
  let addrs: { address: string; family: number }[]
  if (isIP(host)) {
    addrs = [{ address: host, family: isIP(host) }]
  } else {
    try {
      addrs = await lookup(host, { all: true, verbatim: true })
    } catch {
      throw new UnsafeUrlError('URL host does not resolve')
    }
  }
  if (addrs.length === 0 || !addrs.every(a => isPublicAddress(a.address))) {
    throw new UnsafeUrlError('URL host is not public')
  }
  return { url, address: addrs[0].address, family: addrs[0].family === 6 ? 6 : 4 }
}

async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0)
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      const room = maxBytes - total
      chunks.push(value.length > room ? value.subarray(0, room) : value)
      total += Math.min(value.length, room)
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) { out.set(c, off); off += c.length }
  return out
}

/**
 * Fetch a user-supplied URL safely. With init.redirect === 'manual' a 3xx is
 * returned as-is (the caller must pass the next hop back through safeFetch);
 * otherwise GET/HEAD redirects are followed, each target re-checked, and a
 * redirect on any other method is returned unfollowed.
 */
export async function safeFetch(
  input: string | URL,
  init: RequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<SafeResponse> {
  const timeoutMs = opts.timeoutMs ?? 8000
  const maxRedirects = opts.maxRedirects ?? 3
  const maxBytes = opts.maxBytes ?? 2_000_000
  const method = (init.method ?? 'GET').toUpperCase()
  const follow = init.redirect !== 'manual' && (method === 'GET' || method === 'HEAD')

  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout

  let current: string | URL = input
  for (let hop = 0; ; hop++) {
    const { url, address, family } = await resolveSafeUrl(current)
    const dispatcher = new Agent({
      connect: {
        // Pin the TCP connection to the address that passed the check.
        lookup: ((_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
          if (options?.all) cb(null, [{ address, family }])
          else cb(null, address, family)
        }) as unknown as import('node:net').LookupFunction,
      },
    })
    try {
      const res = await undiciFetch(url.href, {
        method,
        headers: init.headers as Record<string, string> | undefined,
        body: init.body as string | undefined,
        redirect: 'manual',
        signal,
        dispatcher,
      })
      const location = res.headers.get('location')
      if (follow && res.status >= 300 && res.status < 400 && location && hop < maxRedirects) {
        await res.body?.cancel().catch(() => {})
        current = new URL(location, url)
        continue
      }
      const bytes = NULL_BODY_STATUS.has(res.status)
        ? null
        : await readCapped(res.body as ReadableStream<Uint8Array> | null, maxBytes)
      const out = new Response(bytes as BodyInit | null, {
        status: res.status,
        statusText: res.statusText,
        headers: Array.from(res.headers.entries()),
      }) as SafeResponse
      Object.defineProperty(out, 'finalUrl', { value: url.href })
      return out
    } finally {
      dispatcher.close().catch(() => {})
    }
  }
}
