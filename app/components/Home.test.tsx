import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Home from './Home';
import { Session } from '@/lib/types';

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), router: { push: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => nav.router, useSearchParams: () => nav.params }));

const heat = { id: 949, title: 'Heat', overview: '', poster_path: null, release_date: '1995-12-15', vote_average: 8 };
const rating = { rating: 4.33, ratingText: '4.33 out of 5', filmUrl: 'https://letterboxd.com/film/heat-1995/', tmdbId: 949 };
const session = {
  code: 'ABCD',
  host: 'davy',
  votingPhase: 'ranking',
  participants: [{ username: 'davy', movies: [] }],
} as unknown as Session;

const dune = { ...heat, id: 438631, title: 'Dune' };
const nominatedBy = (...movies: object[]) => ({ ...session, participants: [{ username: 'davy', movies }] }) as unknown as Session;

let sendRating: () => void;
let pushSession: (session: Session) => void;
let savedMovies: Array<{ id: number; letterboxdRating?: unknown }>[];

beforeEach(() => {
  savedMovies = [];
  nav.params = new URLSearchParams();
  vi.stubGlobal('EventSource', class {
    onmessage?: (event: { data: string }) => void;
    constructor() { pushSession = data => this.onmessage?.({ data: JSON.stringify(data) }); }
    addEventListener() {}
    close() {}
  });
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith('/api/search')) return Promise.resolve(Response.json({ results: [heat], total_pages: 1 }));
    if (url.startsWith('/api/movie/')) return Promise.resolve(Response.json({ runtime: 170, director: 'Michael Mann' }));
    if (url.startsWith('/api/letterboxd?')) {
      return new Promise(resolve => { sendRating = () => resolve(Response.json(rating)); });
    }
    if (url.startsWith('/api/sessions/update')) {
      savedMovies.push(JSON.parse(String(init?.body)).movies);
      return Promise.resolve(Response.json({ success: true, session }));
    }
    return Promise.resolve(Response.json({ slugs: [] }));
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const searchForHeat = async (initialSession = session, button = '+ Nominate') => {
  render(<Home initialSessionData={initialSession} initialUsername="davy" initialSessionCode="ABCD" />);
  fireEvent.change(screen.getByLabelText('Search for movies'), { target: { value: 'heat' } });
  return screen.findByRole('button', { name: button });
};

it('shows results before their ratings arrive', async () => {
  await searchForHeat();
  expect(screen.queryByText(/⭐ 4\.3/)).toBeNull();

  await act(async () => sendRating());
  expect(await screen.findByText(/⭐ 4\.3/)).toBeTruthy();
});

it('saves the rating of a film nominated before it arrived', async () => {
  fireEvent.click(await searchForHeat());
  await waitFor(() => expect(savedMovies).toHaveLength(1), { timeout: 3000 });
  expect(savedMovies[0][0].letterboxdRating).toBeUndefined();

  await act(async () => sendRating());
  await waitFor(() => expect(savedMovies.at(-1)?.[0].letterboxdRating).toEqual(rating), { timeout: 3000 });
});

it('adds a missing rating to an earlier nomination', async () => {
  await searchForHeat(nominatedBy({ ...heat, runtime: 170, director: 'Michael Mann' }), '− Cut');

  await act(async () => sendRating());
  await waitFor(() => expect(savedMovies.at(-1)?.[0].letterboxdRating).toEqual(rating), { timeout: 3000 });
});

it('keeps a rating when a later lookup fails', async () => {
  await searchForHeat();
  await act(async () => sendRating());
  await screen.findByText(/⭐ 4\.3/);

  const defaultFetch = vi.mocked(fetch).getMockImplementation()!;
  const failedLookup = vi.fn(async () => new Response('{}', { status: 404 }));
  vi.mocked(fetch).mockImplementation((url, init) =>
    String(url).startsWith('/api/letterboxd?') ? failedLookup() : defaultFetch(url, init));
  fireEvent.change(screen.getByLabelText('Search for movies'), { target: { value: 'heat 1995' } });
  await waitFor(() => expect(failedLookup).toHaveBeenCalled());
  await act(async () => {});

  expect(screen.getByText(/⭐ 4\.3/)).toBeTruthy();
});

it('keeps an unsaved nomination when an older session update arrives', async () => {
  fireEvent.click(await searchForHeat());
  await act(async () => pushSession(session));

  expect(screen.getByRole('button', { name: '− Cut' })).toBeTruthy();
  await waitFor(() => expect(savedMovies.at(-1)?.map(({ id }) => id)).toEqual([949]), { timeout: 3000 });
});

it('adds a nomination to the list synced from another tab', async () => {
  const nominate = await searchForHeat();
  await act(async () => pushSession(nominatedBy(dune)));
  fireEvent.click(nominate);

  await waitFor(() => expect(savedMovies.at(-1)?.map(({ id }) => id)).toEqual([438631, 949]), { timeout: 3000 });
});

it('loads more films with their ratings, but not while the search is changing', async () => {
  const films = Array.from({ length: 12 }, (_, i) => ({ ...heat, id: i + 1, title: `Film ${i + 1}` }));
  const defaultFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).startsWith('/api/search')) return Response.json({ results: films, total_pages: 1 });
    if (String(url).startsWith('/api/letterboxd?')) return Response.json(rating);
    return defaultFetch(url, init);
  });
  render(<Home initialSessionData={session} initialUsername="davy" initialSessionCode="ABCD" />);
  const input = screen.getByLabelText('Search for movies');
  fireEvent.change(input, { target: { value: 'film' } });
  await waitFor(() => expect(screen.getAllByText(/⭐ 4\.3/)).toHaveLength(5));

  fireEvent.click(screen.getByRole('button', { name: /Load More/ }));
  await waitFor(() => expect(screen.getAllByText(/⭐ 4\.3/)).toHaveLength(10));

  fireEvent.change(input, { target: { value: 'films' } });
  fireEvent.click(screen.getByRole('button', { name: /Load More/ }));
  await act(async () => {});
  expect(screen.queryByRole('heading', { name: 'Film 11' })).toBeNull();
});

it('leaves nominations alone once voting has started', async () => {
  const voting = { ...session, votingPhase: 'vetoing', nominations: [], vetoes: {}, finalRankings: {}, participants: [{ username: 'davy', movies: [heat] }] };
  await searchForHeat(voting as unknown as Session, 'Locked');

  await act(async () => sendRating());
  await screen.findByText(/⭐ 4\.3/);
  await new Promise(resolve => setTimeout(resolve, 1200));
  expect(savedMovies).toEqual([]);
});

it('ignores a slow search once a newer one has started', async () => {
  const answers: Record<string, () => void> = {};
  const defaultFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) => {
    const query = String(url).match(/^\/api\/search\?q=(\w+)/)?.[1];
    if (!query) return defaultFetch(url, init);
    return new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      answers[query] = () => resolve(Response.json({ results: [{ ...heat, title: query }], total_pages: 1 }));
    });
  });
  render(<Home initialSessionData={session} initialUsername="davy" initialSessionCode="ABCD" />);
  const input = screen.getByLabelText('Search for movies');

  fireEvent.change(input, { target: { value: 'older' } });
  await waitFor(() => expect(answers.older).toBeDefined());
  fireEvent.change(input, { target: { value: 'newer' } });
  await waitFor(() => expect(answers.newer).toBeDefined());

  await act(async () => answers.newer());
  await act(async () => answers.older());
  expect(screen.getByRole('heading', { name: 'newer' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'older' })).toBeNull();
});

it('offers to start a new night again after leaving a join link', async () => {
  nav.params = new URLSearchParams('join=ABCD');
  vi.mocked(fetch).mockImplementation(async () => Response.json({ success: true, session }));
  const { rerender } = render(<Home />);
  await waitFor(() => expect(screen.queryByText(/Start Movie Night/)).toBeNull());

  nav.params = new URLSearchParams();
  rerender(<Home />);
  expect(await screen.findByText(/Start Movie Night/)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Session code to join').value).toBe('');
});
