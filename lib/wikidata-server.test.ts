import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetLetterboxdSlugs, getLetterboxdSlugs } from './wikidata-server';
import { CACHE_CONFIG } from './constants';

const redis = vi.hoisted(() => ({ get: vi.fn(), setex: vi.fn(), del: vi.fn() }));
vi.mock('./redis', () => ({ default: () => redis }));

const sparql = (...slugs: string[]) =>
  Response.json({ results: { bindings: slugs.map(value => ({ slug: { type: 'literal', value } })) } });

beforeEach(() => {
  vi.resetAllMocks();
  redis.get.mockResolvedValue(null);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('wikidata-server', () => {
  it('looks up the slug by TMDB movie ID and caches it long-term', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sparql('heat-1995'));

    await expect(getLetterboxdSlugs('949')).resolves.toEqual(['heat-1995']);
    expect(decodeURIComponent(String(fetchMock.mock.calls[0][0]))).toContain('wdt:P4947 "949"; wdt:P6127 ?slug');
    expect(redis.setex).toHaveBeenCalledWith('letterboxd:slugs:949', CACHE_CONFIG.SLUG_TTL, '["heat-1995"]');
  });

  it('caches "no link" briefly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sparql());

    await expect(getLetterboxdSlugs('1698863')).resolves.toEqual([]);
    expect(redis.setex).toHaveBeenCalledWith('letterboxd:slugs:1698863', CACHE_CONFIG.SLUG_MISS_TTL, '[]');
  });

  it.each([['["heat-1995"]', ['heat-1995']], ['[]', []]])('serves cached %s without a request', async (cached, expected) => {
    redis.get.mockResolvedValue(cached);
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    await expect(getLetterboxdSlugs('949')).resolves.toEqual(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an HTTP error', () => Promise.resolve(new Response('', { status: 429 }))],
    ['a network error', () => Promise.reject(new Error('timeout'))],
    ['a malformed body', () => Promise.resolve(new Response('<html>'))],
  ])('returns null and caches nothing on %s', async (_, respond) => {
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(respond);

    await expect(getLetterboxdSlugs('949')).resolves.toBeNull();
    expect(redis.setex).not.toHaveBeenCalled();
  });

  it('accepts real slug shapes and drops values that could alter the URL', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sparql('sx_tape', 'film:358698', '../dave', 'a?b', 'a/b'));

    await expect(getLetterboxdSlugs('1')).resolves.toEqual(['sx_tape', 'film:358698']);
  });

  it('forgets a mapping', async () => {
    await forgetLetterboxdSlugs('949');
    expect(redis.del).toHaveBeenCalledWith('letterboxd:slugs:949');
  });
});
