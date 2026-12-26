import getRedisClient from './redis';
import { API_CONFIG, CACHE_CONFIG } from './constants';

// Volunteer-edited values that end up in a URL path. Letterboxd slugs are
// mostly kebab-case, but `sx_tape` and `film:358698` are real ones.
const SLUG_PATTERN = /^[a-z0-9_:-]+$/i;

// No film has more than 5 today; a vandalised entry shouldn't cost us hundreds
// of Letterboxd requests.
const MAX_SLUGS = 5;

const slugCacheKey = (tmdbId: string) => `letterboxd:slugs:${tmdbId}`;

interface SparqlResponse {
  results: { bindings: Array<{ slug: { value: string } }> };
}

async function queryWikidata(tmdbId: string): Promise<string[] | null> {
  // P4947 = TMDB movie ID, P6127 = Letterboxd film ID
  const query = `SELECT DISTINCT ?slug WHERE { ?film wdt:P4947 "${tmdbId}"; wdt:P6127 ?slug }`;

  try {
    const response = await fetch(`${API_CONFIG.WIKIDATA_SPARQL_URL}?query=${encodeURIComponent(query)}`, {
      headers: {
        'Accept': 'application/sparql-results+json',
        // Wikimedia rejects requests without a descriptive User-Agent
        'User-Agent': 'film-rating-lookup/1.0',
      },
      signal: AbortSignal.timeout(5_000),
    });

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
 * Letterboxd slugs Wikidata lists for a TMDB movie. Usually one, but a few
 * hundred films have several, so callers must check the page's own TMDB ID.
 * Empty = no link exists (cached briefly); null = Wikidata didn't answer
 * (never cached).
 */
export async function getLetterboxdSlugs(tmdbId: string): Promise<string[] | null> {
  const redis = getRedisClient();
  const cached = await redis.get(slugCacheKey(tmdbId));
  if (cached) {
    return JSON.parse(cached);
  }

  const slugs = await queryWikidata(tmdbId);
  if (slugs === null) {
    return null;
  }

  if (slugs.length === 0) {
    console.info(`No usable Letterboxd link on Wikidata for TMDB ${tmdbId}`);
  }

  await redis.setex(
    slugCacheKey(tmdbId),
    slugs.length > 0 ? CACHE_CONFIG.SLUG_TTL : CACHE_CONFIG.SLUG_MISS_TTL,
    JSON.stringify(slugs)
  );
  return slugs;
}

/** Treat a film as unlinked until the short miss TTL expires. */
export async function rejectLetterboxdSlugs(tmdbId: string): Promise<void> {
  await getRedisClient().setex(slugCacheKey(tmdbId), CACHE_CONFIG.SLUG_MISS_TTL, '[]');
}
