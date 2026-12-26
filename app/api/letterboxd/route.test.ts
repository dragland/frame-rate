import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';
import { fetchLetterboxdRating } from '@/lib/letterboxd-rating-server';

const redis = vi.hoisted(() => ({ get: vi.fn(), setex: vi.fn() }));
vi.mock('@/lib/redis', () => ({ default: () => redis }));
vi.mock('@/lib/letterboxd-rating-server', () => ({ fetchLetterboxdRating: vi.fn() }));

const mockFetchRating = vi.mocked(fetchLetterboxdRating);
const heat = { rating: 4.33, ratingText: '4.33 out of 5', filmUrl: 'https://letterboxd.com/film/heat-1995/', tmdbId: 949 };
const get = (tmdbId: string) => GET(new NextRequest(`http://localhost/api/letterboxd?tmdbId=${tmdbId}`));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const store = new Map<string, string>();
  redis.get.mockImplementation(async (key: string) => store.get(key) ?? null);
  redis.setex.mockImplementation(async (key: string, _ttl: number, value: string) => { store.set(key, value); });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/letterboxd', () => {
  it.each([
    ['a rating', heat, 200],
    ['an unrated film', 'unrated' as const, 404],
  ])('looks %s up once', async (_, result, status) => {
    mockFetchRating.mockResolvedValue(result);

    expect((await get('949')).status).toBe(status);
    expect((await get('949')).status).toBe(status);
    expect(mockFetchRating).toHaveBeenCalledTimes(1);
    expect(redis.setex).toHaveBeenCalledWith('letterboxd:rating:949', 21_600, JSON.stringify(result));
  });

  it('retries when the last lookup got no answer', async () => {
    mockFetchRating.mockResolvedValueOnce(null).mockResolvedValueOnce(heat);

    expect((await get('949')).status).toBe(404);
    await expect((await get('949')).json()).resolves.toEqual(heat);
  });

  it('still answers when Redis is failing', async () => {
    redis.get.mockRejectedValue(new Error('down'));
    redis.setex.mockRejectedValue(new Error('down'));
    mockFetchRating.mockResolvedValue(heat);

    await expect((await get('949')).json()).resolves.toEqual(heat);
  });

  it('still answers when Redis hangs', async () => {
    vi.useFakeTimers();
    redis.get.mockReturnValue(new Promise(() => {}));
    redis.setex.mockReturnValue(new Promise(() => {}));
    mockFetchRating.mockResolvedValue(heat);

    const response = get('949');
    await vi.advanceTimersByTimeAsync(2_000);
    await expect((await response).json()).resolves.toEqual(heat);
  });

  it.each(['0949', '12345678901', 'abc', '-1', ''])('rejects the ID %j', async (id) => {
    expect((await get(id)).status).toBe(400);
    expect(mockFetchRating).not.toHaveBeenCalled();
  });
});
