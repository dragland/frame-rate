import { readCache, writeCache } from './cache';
import { API_CONFIG, CACHE_CONFIG } from './constants';

// Anyone can edit these values, and they go into a URL path. `sx_tape` and
// `film:358698` are real Letterboxd slugs.
const SLUG_PATTERN = /^[a-z0-9_:-]+$/i;

// No film has more. Without a cap, one vandalised entry could cost hundreds of
// Letterboxd requests.
const MAX_SLUGS = 5;

// Wikidata can ban clients that keep sending requests after a 429
let pausedUntil = 0;

const slugCacheKey = (tmdbId: string) => `letterboxd:slugs:${tmdbId}`;

interface SparqlResponse {
  results: { bindings: Array<{ slug: { value: string } }> };
}

async function queryWikidata(tmdbId: string): Promise<string[] | null> {
  if (Date.now() < pausedUntil) {
    return null;
  }

  // P4947 = TMDB movie ID, P6127 = Letterboxd film ID
  const query = `SELECT DISTINCT ?slug WHERE { ?film wdt:P4947 "${tmdbId}"; wdt:P6127 ?slug }`;

  try {
    const response = await fetch(`${API_CONFIG.WIKIDATA_SPARQL_URL}?query=${encodeURIComponent(query)}`, {
      headers: {
        'Accept': 'application/sparql-results+json',
        // Wikimedia blocks requests without a descriptive User-Agent
        'User-Agent': 'film-rating-lookup/1.0',
      },
      signal: AbortSignal.timeout(5_000),
    });

    if (response.status === 429) {
      const retryAfterSeconds = Number(response.headers.get('Retry-After')) || 60;
      pausedUntil = Date.now() + retryAfterSeconds * 1_000;
    }

    if (!response.ok) {
      console.warn(`Wikidata lookup failed for TMDB ${tmdbId}: HTTP ${response.status}`);
      return null;
    }

    const data: SparqlResponse = await response.json();
    return data.results.bindings
      .map(binding => binding.slug.value)
      .filter(slug => SLUG_PATTERN.test(slug))
      .slice(0, MAX_SLUGS);
  } catch (error) {
    console.warn(`Wikidata lookup failed for TMDB ${tmdbId}:`, error);
    return null;
  }
}

/**
 * Slugs can be wrong or multiple, so callers must check the page's own TMDB ID.
 * Returns an empty list when Wikidata has no link, and null when it didn't answer.
 */
export async function getLetterboxdSlugs(tmdbId: string): Promise<string[] | null> {
  const cached = await readCache<string[]>(slugCacheKey(tmdbId));
  if (cached) {
    return cached;
  }

  const slugs = await queryWikidata(tmdbId);
  if (slugs === null) {
    return null;
  }

  if (slugs.length === 0) {
    console.info(`No usable Letterboxd link on Wikidata for TMDB ${tmdbId}`);
  }

  await writeCache(
    slugCacheKey(tmdbId),
    slugs.length > 0 ? CACHE_CONFIG.SLUG_TTL : CACHE_CONFIG.SLUG_MISS_TTL,
    slugs
  );
  return slugs;
}

/** Treat a film as unlinked until the short miss TTL expires. */
export async function rejectLetterboxdSlugs(tmdbId: string): Promise<void> {
  await writeCache(slugCacheKey(tmdbId), CACHE_CONFIG.SLUG_MISS_TTL, []);
}
