import { NextRequest, NextResponse } from 'next/server';
import { readCache, writeCache } from '@/lib/cache';
import { CACHE_CONFIG } from '@/lib/constants';
import { fetchLetterboxdRating, LetterboxdRatingData } from '@/lib/letterboxd-rating-server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const tmdbId = searchParams.get('tmdbId');

  // Each distinct ID can add a key to the Redis that holds live sessions
  if (!tmdbId || !/^[1-9]\d{0,9}$/.test(tmdbId)) {
    return NextResponse.json({ error: 'tmdbId parameter is required and must be a positive integer' }, { status: 400 });
  }

  const cacheKey = `letterboxd:rating:${tmdbId}`;

  let rating = await readCache<LetterboxdRatingData | 'unrated'>(cacheKey);

  if (!rating) {
    rating = await fetchLetterboxdRating(tmdbId);
    if (rating) {
      await writeCache(cacheKey, CACHE_CONFIG.TTL, rating);
    }
  }

  return rating && rating !== 'unrated'
    ? NextResponse.json(rating)
    : NextResponse.json({ error: 'Rating not found' }, { status: 404 });
}
