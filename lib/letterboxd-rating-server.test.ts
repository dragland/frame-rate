import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractLetterboxdFilmUrl,
  extractLetterboxdRating,
  extractTmdbMovieId,
  fetchLetterboxdRating,
} from './letterboxd-rating-server';

const redisStore = vi.hoisted(() => new Map<string, string>());
vi.mock('./redis', () => ({
  default: () => ({
    get: async (key: string) => redisStore.get(key) ?? null,
    setex: async (key: string, _ttl: number, value: string) => { redisStore.set(key, value); },
  }),
}));

// Attribute shapes lifted from a real film page (Dec 2026 markup)
const filmPage = (tmdbId: number, slug: string, rating?: string, type = 'movie') => [
  `<meta property="og:url" content="https://letterboxd.com/film/${slug}/">`,
  rating ? `<meta name="twitter:data2" content="${rating} out of 5">` : '',
  `<body class="film backdropped" data-type="film" data-tmdb-type="${type}" data-tmdb-id="${tmdbId}">`,
].join('');

const CHALLENGE = '<title>Just a moment...</title>';
const JINA = 'https://r.jina.ai/';
const film = (slug: string) => `https://letterboxd.com/film/${slug}/`;

/** Fake network: Wikidata answers with `slugs`, everything else from `pages` (missing = 404). */
const stubNetwork = (slugs: string[] | 'down', pages: Record<string, string> = {}) => {
  const requested: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (new URL(url).hostname.endsWith('wikidata.org')) {
      requested.push('wikidata');
      return slugs === 'down'
        ? new Response('', { status: 503 })
        : Response.json({ results: { bindings: slugs.map(value => ({ slug: { value } })) } });
    }
    requested.push(url);
    return url in pages ? new Response(pages[url]) : new Response('', { status: 404 });
  });
  return requested;
};

beforeEach(() => {
  redisStore.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('letterboxd-rating-server', () => {
  describe('extractLetterboxdRating', () => {
    it('extracts the rating from twitter:data2 metadata', () => {
      const html = '<meta name="twitter:label2" content="Average rating"><meta name="twitter:data2" content="4.27 out of 5">';

      expect(extractLetterboxdRating(html)).toEqual({
        rating: 4.27,
        ratingText: '4.27 out of 5',
      });
    });

    it('extracts the rating when meta attributes are reversed', () => {
      const html = '<meta content="3.8 out of 5" name="twitter:data2">';

      expect(extractLetterboxdRating(html)).toEqual({
        rating: 3.8,
        ratingText: '3.8 out of 5',
      });
    });

    it('falls back to JSON-LD aggregateRating metadata', () => {
      const html = '{"aggregateRating":{"bestRating":5,"reviewCount":709213,"@type":"aggregateRating","ratingValue":4.27}}';

      expect(extractLetterboxdRating(html)).toEqual({
        rating: 4.27,
        ratingText: '4.27 out of 5',
      });
    });

    it('returns null when a rating cannot be found', () => {
      expect(extractLetterboxdRating('<html></html>')).toBeNull();
    });
  });

  describe('extractLetterboxdFilmUrl', () => {
    it('extracts the canonical film URL', () => {
      const html = '<link rel="canonical" href="https://letterboxd.com/film/fight-club/">';

      expect(extractLetterboxdFilmUrl(html, 'https://letterboxd.com/tmdb/550/')).toBe('https://letterboxd.com/film/fight-club/');
    });

    it('normalizes relative canonical URLs', () => {
      const html = '<link rel="canonical" href="/film/fight-club/">';

      expect(extractLetterboxdFilmUrl(html, 'https://letterboxd.com/tmdb/550/')).toBe('https://letterboxd.com/film/fight-club/');
    });

    it('uses the fallback URL when no canonical URL exists', () => {
      expect(extractLetterboxdFilmUrl('<html></html>', 'https://letterboxd.com/tmdb/550/')).toBe('https://letterboxd.com/tmdb/550/');
    });
  });

  describe('extractTmdbMovieId', () => {
    it('reads the movie ID from the body tag', () => {
      expect(extractTmdbMovieId(filmPage(949, 'heat-1995'))).toBe('949');
    });

    it('rejects TV entries, whose IDs can collide with movie IDs', () => {
      expect(extractTmdbMovieId('<body data-tmdb-type="tv" data-tmdb-id="949">')).toBeNull();
    });

    it('returns null when the page declares no ID', () => {
      expect(extractTmdbMovieId('<body class="film">')).toBeNull();
      expect(extractTmdbMovieId('<body data-tmdb-type="movie" data-tmdb-id="">')).toBeNull();
    });
  });

  describe('fetchLetterboxdRating', () => {
    it('reads the rating from the film page Wikidata points to', async () => {
      stubNetwork(['heat-1995'], { [film('heat-1995')]: filmPage(949, 'heat-1995', '4.33') });

      await expect(fetchLetterboxdRating('949')).resolves.toEqual({
        rating: 4.33,
        ratingText: '4.33 out of 5',
        filmUrl: 'https://letterboxd.com/film/heat-1995/',
        tmdbId: 949,
      });
    });

    it('falls back to the reader proxy, and links the current slug when Wikidata has an old one', async () => {
      stubNetwork(['film:358698'], {
        [film('film:358698')]: CHALLENGE,
        [JINA + film('film:358698')]: filmPage(76115, 'goodbye-mama-2011', '3.1'),
      });

      await expect(fetchLetterboxdRating('76115')).resolves.toMatchObject({
        rating: 3.1,
        filmUrl: 'https://letterboxd.com/film/goodbye-mama-2011/',
      });
    });

    it('tries each slug until one declares the right ID', async () => {
      stubNetwork(['gone', 'heat', 'heat-1995'], {
        [film('heat')]: filmPage(42023, 'heat', '3.03'),
        [film('heat-1995')]: filmPage(949, 'heat-1995', '4.33'),
      });

      await expect(fetchLetterboxdRating('949')).resolves.toMatchObject({ rating: 4.33 });
    });

    it.each([
      ['a different film', { [film('heat')]: filmPage(42023, 'heat', '3.03') }],
      ['a TV entry sharing the ID', { [film('heat')]: filmPage(949, 'heat', '3.03', 'tv') }],
      ['a missing page', {}],
    ])('returns no rating for %s, and stops asking for a while', async (_, pages) => {
      const requested = stubNetwork(['heat'], pages);

      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();
      expect(requested).toEqual(['wikidata', film('heat')]);

      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();
      expect(requested).toHaveLength(2);
    });

    it.each([
      ['a Cloudflare challenge', CHALLENGE],
      ['an unrecognised page', '<title>Attention Required</title><body>'],
    ])('recovers without asking Wikidata again after %s', async (_, blockedPage) => {
      stubNetwork(['heat-1995'], {
        [film('heat-1995')]: blockedPage,
        [JINA + film('heat-1995')]: blockedPage,
      });
      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();

      const requested = stubNetwork('down', { [film('heat-1995')]: filmPage(949, 'heat-1995', '4.33') });
      await expect(fetchLetterboxdRating('949')).resolves.toMatchObject({ rating: 4.33 });
      expect(requested).toEqual([film('heat-1995')]);
    });

    it('recovers as soon as Wikidata does', async () => {
      stubNetwork('down');
      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();

      stubNetwork(['heat-1995'], { [film('heat-1995')]: filmPage(949, 'heat-1995', '4.33') });
      await expect(fetchLetterboxdRating('949')).resolves.toMatchObject({ rating: 4.33 });
    });

    it('returns no rating when the right film has no average yet', async () => {
      stubNetwork(['unreleased'], { [film('unreleased')]: filmPage(949, 'unreleased') });

      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();
    });
  });
});
