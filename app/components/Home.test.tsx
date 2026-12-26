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

let sendRating: () => void;
let savedMovies: Array<{ id: number; letterboxdRating?: unknown }>[];

beforeEach(() => {
  savedMovies = [];
  nav.params = new URLSearchParams();
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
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
