import { getLetterboxdSlugs, rejectLetterboxdSlugs } from './wikidata-server';

export interface LetterboxdRatingData {
  rating: number;
  ratingText: string;
  filmUrl: string;
  tmdbId: number;
}

const LETTERBOXD_BASE_URL = 'https://letterboxd.com';
const JINA_READER_BASE_URL = 'https://r.jina.ai/';

const LETTERBOXD_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

// Optional: raises Jina Reader's rate limit from 20 to 500 requests/min
const JINA_AUTH_HEADERS: Record<string, string> = process.env.JINA_API_KEY
  ? { Authorization: `Bearer ${process.env.JINA_API_KEY}` }
  : {};

function isCloudflareChallenge(html: string): boolean {
  return html.includes('challenges.cloudflare.com') || html.includes('<title>Just a moment...</title>');
}

export function extractLetterboxdRating(html: string): Pick<LetterboxdRatingData, 'rating' | 'ratingText'> | null {
  const rating = (
    html.match(/<meta\s+name=["']twitter:data2["']\s+content=["'](\d+(?:\.\d+)?)\s+out of 5["']/i)
    ?? html.match(/<meta\s+content=["'](\d+(?:\.\d+)?)\s+out of 5["']\s+name=["']twitter:data2["']/i)
    ?? html.match(/"aggregateRating"\s*:\s*\{[^}]*"ratingValue"\s*:\s*(\d+(?:\.\d+)?)/i)
  )?.[1];

  return rating ? { rating: Number.parseFloat(rating), ratingText: `${rating} out of 5` } : null;
}

/**
 * The film's current URL. Wikidata can hold an old slug that Letterboxd
 * redirects, but watchlists list the current one.
 */
export function extractLetterboxdFilmUrl(html: string, fallbackUrl: string): string {
  return html.match(/<meta\s+property="og:url"\s+content="(https:\/\/letterboxd\.com\/film\/[^"/]+\/?)"/i)?.[1] ?? fallbackUrl;
}

export type LetterboxdPage = { html: string; url: string };

// 'not-found' = Letterboxd said the page doesn't exist (cacheable);
// null = we couldn't get a real answer (Cloudflare block, network) — retryable
export type LetterboxdFetchResult = LetterboxdPage | 'not-found' | null;

async function fetchDirectLetterboxdHtml(path: string): Promise<LetterboxdFetchResult> {
  const url = `${LETTERBOXD_BASE_URL}${path}`;

  try {
    const response = await fetch(url, {
      headers: LETTERBOXD_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status === 404) {
      return 'not-found';
    }

    if (!response.ok) {
      return null;
    }

    const html = await response.text();

    if (isCloudflareChallenge(html)) {
      return null;
    }

    return {
      html,
      url: response.url,
    };
  } catch {
    return null;
  }
}

async function fetchProxiedLetterboxdHtml(path: string): Promise<LetterboxdFetchResult> {
  const letterboxdUrl = `${LETTERBOXD_BASE_URL}${path}`;

  try {
    const response = await fetch(`${JINA_READER_BASE_URL}${letterboxdUrl}`, {
      headers: {
        ...LETTERBOXD_HEADERS,
        ...JINA_AUTH_HEADERS,
        'X-Respond-With': 'html',
      },
      signal: AbortSignal.timeout(15_000),
    });

    // Jina forwards a 404 for missing pages. Its 422s are ambiguous (also
    // used for Jina-side fetch failures), so those fall through to null —
    // retryable rather than cached as not-found
    if (response.status === 404) {
      return 'not-found';
    }

    if (!response.ok) {
      return null;
    }

    const html = await response.text();

    if (isCloudflareChallenge(html)) {
      return null;
    }

    return {
      html,
      url: letterboxdUrl,
    };
  } catch {
    return null;
  }
}

/**
 * Fetch a Letterboxd page: direct first, Jina Reader proxy when Cloudflare
 * blocks us.
 */
export async function fetchLetterboxdHtml(path: string): Promise<LetterboxdFetchResult> {
  const direct = await fetchDirectLetterboxdHtml(path);
  if (direct !== null) {
    return direct;
  }

  return fetchProxiedLetterboxdHtml(path);
}

/** Null for TV entries, because TMDB reuses the same numbers for movies and TV. */
function extractTmdbMovieId(html: string): string | null {
  const tag = html.match(/<body\b[^>]*>/i)?.[0];
  if (!tag || !/\bdata-tmdb-type=["']movie["']/i.test(tag)) {
    return null;
  }
  return tag.match(/\bdata-tmdb-id=["'](\d+)["']/i)?.[1] ?? null;
}

/**
 * Finds the film page through Wikidata because Cloudflare blocks Letterboxd's
 * /tmdb/<id>/ redirect. Callers can cache 'unrated', which means the right page
 * shows no average. They must not cache null, which means no page was confirmed.
 */
export async function fetchLetterboxdRating(tmdbId: string): Promise<LetterboxdRatingData | 'unrated' | null> {
  const slugs = await getLetterboxdSlugs(tmdbId);

  if (!slugs || slugs.length === 0) {
    return null;
  }

  for (const slug of slugs) {
    const page = await fetchLetterboxdHtml(`/film/${slug}/`);

    if (page === 'not-found') {
      console.warn(`Letterboxd has no page at /film/${slug}/ (TMDB ${tmdbId})`);
      continue;
    }

    // A block or challenge page doesn't prove the slug wrong
    if (page === null || !/<body\b[^>]*\bdata-tmdb-type=/i.test(page.html)) {
      console.warn(`Letterboxd blocked or unreadable at /film/${slug}/ (TMDB ${tmdbId})`);
      return null;
    }

    const pageTmdbId = extractTmdbMovieId(page.html);
    if (pageTmdbId !== tmdbId) {
      console.warn(`Letterboxd /film/${slug}/ declares TMDB movie ${pageTmdbId ?? 'none'}, expected ${tmdbId}`);
      continue;
    }

    const rating = extractLetterboxdRating(page.html);
    if (!rating) {
      return 'unrated';
    }

    return {
      ...rating,
      filmUrl: extractLetterboxdFilmUrl(page.html, page.url),
      tmdbId: Number.parseInt(tmdbId, 10),
    };
  }

  await rejectLetterboxdSlugs(tmdbId);
  return null;
}
