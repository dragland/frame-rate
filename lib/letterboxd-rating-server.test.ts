import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractLetterboxdFilmUrl,
  extractLetterboxdRating,
  extractTmdbMovieId,
  fetchLetterboxdRating,
} from './letterboxd-rating-server';
import { forgetLetterboxdSlugs, getLetterboxdSlugs } from './wikidata-server';

vi.mock('./wikidata-server', () => ({
  getLetterboxdSlugs: vi.fn(),
  forgetLetterboxdSlugs: vi.fn(),
}));

const mockGetSlugs = vi.mocked(getLetterboxdSlugs);
const mockForgetSlugs = vi.mocked(forgetLetterboxdSlugs);

const filmPage = (tmdbId: number, slug: string, rating?: string) => [
  `<link rel="canonical" href="https://letterboxd.com/film/${slug}/">`,
  rating ? `<meta name="twitter:data2" content="${rating} out of 5">` : '',
  `<body class="film backdropped" data-type="film" data-tmdb-type="movie" data-tmdb-id="${tmdbId}">`,
].join('');

const ok = (html: string) => new Response(html, { status: 200 });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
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
      mockGetSlugs.mockResolvedValue(['heat-1995']);
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(filmPage(949, 'heat-1995', '4.33')));

      await expect(fetchLetterboxdRating('949')).resolves.toEqual({
        rating: 4.33,
        ratingText: '4.33 out of 5',
        filmUrl: 'https://letterboxd.com/film/heat-1995/',
        tmdbId: 949,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('https://letterboxd.com/film/heat-1995/');
    });

    it('falls back to the reader proxy when direct Letterboxd fetching fails', async () => {
      mockGetSlugs.mockResolvedValue(['fight-club']);
      const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockRejectedValueOnce(new Error('blocked'))
        .mockResolvedValueOnce(ok(filmPage(550, 'fight-club', '4.27')));

      await expect(fetchLetterboxdRating('550')).resolves.toMatchObject({ rating: 4.27, tmdbId: 550 });
      expect(fetchMock.mock.calls[1][0]).toBe('https://r.jina.ai/https://letterboxd.com/film/fight-club/');
    });

    it.each([
      ['Wikidata has no link', []],
      ['Wikidata is down', null],
    ])('makes no Letterboxd request when %s', async (_, slugs) => {
      mockGetSlugs.mockResolvedValue(slugs);
      const fetchMock = vi.spyOn(globalThis, 'fetch');

      await expect(fetchLetterboxdRating('1698863')).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('never returns a rating from a different film, and drops the bad mapping', async () => {
      mockGetSlugs.mockResolvedValue(['heat']);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(filmPage(42023, 'heat', '3.03')));

      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();
      expect(mockForgetSlugs).toHaveBeenCalledWith('949');
    });

    it('drops the mapping when the film page no longer exists', async () => {
      mockGetSlugs.mockResolvedValue(['renamed']);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 404 }));

      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();
      expect(mockForgetSlugs).toHaveBeenCalledWith('949');
    });

    it('tries each slug until one declares the right ID', async () => {
      mockGetSlugs.mockResolvedValue(['heat', 'heat-1995']);
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(ok(filmPage(42023, 'heat', '3.03')))
        .mockResolvedValueOnce(ok(filmPage(949, 'heat-1995', '4.33')));

      await expect(fetchLetterboxdRating('949')).resolves.toMatchObject({ rating: 4.33 });
      expect(mockForgetSlugs).not.toHaveBeenCalled();
    });

    it('keeps the mapping when Letterboxd blocks us', async () => {
      mockGetSlugs.mockResolvedValue(['heat-1995']);
      const challenge = '<title>Just a moment...</title>';
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(challenge, { status: 403 }))
        .mockResolvedValueOnce(ok(challenge));

      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();
      expect(mockForgetSlugs).not.toHaveBeenCalled();
    });

    it('keeps the mapping when the right film has no average yet', async () => {
      mockGetSlugs.mockResolvedValue(['unreleased']);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(filmPage(949, 'unreleased')));

      await expect(fetchLetterboxdRating('949')).resolves.toBeNull();
      expect(mockForgetSlugs).not.toHaveBeenCalled();
    });
  });
});
