import { NextRequest, NextResponse } from 'next/server';
import { readCache, writeCache } from '@/lib/cache';
import { API_CONFIG, CACHE_CONFIG } from '@/lib/constants';
import { isPositiveInteger } from '@/lib/validation';

const TMDB_API_KEY = process.env.TMDB_API_KEY;

interface TMDBPerson {
  job?: string;
  name?: string;
}

interface TMDBMovieDetails {
  credits?: {
    crew?: TMDBPerson[];
  };
  runtime?: number;
  director?: string;
  [key: string]: unknown;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ movieId: string }> }
) {
  const { movieId } = await params;
  const parsedMovieId = Number.parseInt(movieId, 10);

  if (!isPositiveInteger(parsedMovieId)) {
    return NextResponse.json({ error: 'movieId must be a positive integer' }, { status: 400 });
  }

  if (!TMDB_API_KEY) {
    return NextResponse.json({ error: 'TMDB API key not configured' }, { status: 500 });
  }

  const cacheKey = `tmdb:movie:${parsedMovieId}`;

  try {
    const cached = await readCache<TMDBMovieDetails>(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    const response = await fetch(
      `${API_CONFIG.TMDB_BASE_URL}/movie/${parsedMovieId}?api_key=${TMDB_API_KEY}&append_to_response=credits`
    );

    if (!response.ok) {
      throw new Error('TMDB API request failed');
    }

    const data: TMDBMovieDetails = await response.json();

    const director = data.credits?.crew?.find(
      (person: TMDBPerson) => person.job === 'Director'
    )?.name;

    const movieData = {
      ...data,
      director
    };

    await writeCache(cacheKey, CACHE_CONFIG.TTL, movieData);

    return NextResponse.json(movieData);
  } catch (error) {
    console.error('Movie details error:', error);
    return NextResponse.json({ error: 'Failed to fetch movie details' }, { status: 500 });
  }
} 
