import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLetterboxdSlugs, rejectLetterboxdSlugs } from './wikidata-server';

const redis = vi.hoisted(() => ({ get: vi.fn(), setex: vi.fn() }));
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
  vi.useRealTimers();
});

describe('wikidata-server', () => {
  it('looks up the slug by TMDB movie ID and caches it long-term', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sparql('heat-1995'));

    await expect(getLetterboxdSlugs('949')).resolves.toEqual(['heat-1995']);
    expect(decodeURIComponent(String(fetchMock.mock.calls[0][0]))).toContain('wdt:P4947 "949"; wdt:P6127 ?slug');
    expect(redis.setex).toHaveBeenCalledWith('letterboxd:slugs:949', 2_592_000, '["heat-1995"]');
  });

  it('caches "no link" briefly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sparql());

    await expect(getLetterboxdSlugs('1698863')).resolves.toEqual([]);
    expect(redis.setex).toHaveBeenCalledWith('letterboxd:slugs:1698863', 86_400, '[]');
  });

  it.each([['["heat-1995"]', ['heat-1995']], ['[]', []]])('serves cached %s without a request', async (cached, expected) => {
    redis.get.mockResolvedValue(cached);
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    await expect(getLetterboxdSlugs('949')).resolves.toEqual(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an HTTP error', () => Promise.resolve(new Response('', { status: 503 }))],
    ['a network error', () => Promise.reject(new Error('timeout'))],
    ['a malformed body', () => Promise.resolve(new Response('<html>'))],
  ])('returns null and caches nothing on %s', async (_, respond) => {
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(respond);

    await expect(getLetterboxdSlugs('949')).resolves.toBeNull();
    expect(redis.setex).not.toHaveBeenCalled();
  });

  it('stops asking until Retry-After has passed', async () => {
    vi.useFakeTimers({ now: 0 });
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '30' } }))
      .mockResolvedValueOnce(sparql('heat-1995'));

    await expect(getLetterboxdSlugs('949')).resolves.toBeNull();
    vi.setSystemTime(29_000);
    await expect(getLetterboxdSlugs('949')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.setSystemTime(31_000);
    await expect(getLetterboxdSlugs('949')).resolves.toEqual(['heat-1995']);
  });

  it('accepts real slug shapes and drops values that could alter the URL', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sparql('sx_tape', 'film:358698', '../dave', 'a?b', 'a/b'));

    await expect(getLetterboxdSlugs('1')).resolves.toEqual(['sx_tape', 'film:358698']);
  });

  it('caps how many slugs one film can make us fetch', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sparql(...Array.from({ length: 200 }, (_, i) => `spam-${i}`)));

    await expect(getLetterboxdSlugs('1')).resolves.toHaveLength(5);
  });

  it('replaces a rejected mapping with a short-lived miss', async () => {
    await rejectLetterboxdSlugs('949');
    expect(redis.setex).toHaveBeenCalledWith('letterboxd:slugs:949', 86_400, '[]');
  });
});
