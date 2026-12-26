'use client';

import React, { useState, useEffect, useCallback, useEffectEvent, useMemo, useRef, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { searchMovies, Movie, getMovieDetails, formatRuntime } from '@/lib/tmdb';
import { getLetterboxdRating, getLetterboxdWatchlist, filmSlugFromUrl } from '@/lib/letterboxd';
import { createSession, joinSession, updateMovies, leaveSession, debounce, DebouncedFunction } from '@/lib/session';
import { Session } from '@/lib/types';
import { canStartVoting, startVoting } from '@/lib/voting';
import VotingModal from './VotingModal';
import ProfilePicture from './ProfilePicture';
import BackgroundInstructions from './BackgroundInstructions';
import MovieCard from './MovieCard';
import DraggableMovieItem from './DraggableMovieItem';

interface HomeProps {
  initialSessionData?: Session;
  initialUsername?: string;
  initialSessionCode?: string;
}

export default function Home({ initialSessionData, initialUsername, initialSessionCode }: HomeProps = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [username, setUsername] = useState(initialUsername || '');
  const sessionCode = initialSessionCode || '';
  const [joinCode, setJoinCode] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Movie[]>([]);
  const [cachedRawResults, setCachedRawResults] = useState<Movie[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [hasMoreResults, setHasMoreResults] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [myMovies, setMyMovies] = useState<Movie[]>(
    initialSessionData && initialUsername 
      ? initialSessionData.participants.find(p => p.username === initialUsername)?.movies || []
      : []
  );
  const [isLoading, setIsLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [expandedDescriptions, setExpandedDescriptions] = useState<Set<number>>(new Set());
  const [justCopied, setJustCopied] = useState(false);
  const [sessionData, setSessionData] = useState<Session | null>(initialSessionData || null);
  const [sessionError, setSessionError] = useState<string>('');
  const [showVotingModal, setShowVotingModal] = useState(false);
  const myMoviesRef = useRef(myMovies);
  const hasPendingMovieSaveRef = useRef(false);
  const isVotingLockedRef = useRef(false);
  const searchAbortRef = useRef(new AbortController());
  const debouncedUpdateSessionRef = useRef<DebouncedFunction<(movies: Movie[]) => void> | null>(null);
  // username → their Letterboxd watchlist film slugs
  const [watchlists, setWatchlists] = useState<Record<string, string[]>>({});
  const requestedWatchlistsRef = useRef<Set<string>>(new Set());

  const replaceMyMovies = (movies: Movie[]) => {
    myMoviesRef.current = movies;
    setMyMovies(movies);
  };

  const editMyMovies = (movies: Movie[]) => {
    hasPendingMovieSaveRef.current = true;
    replaceMyMovies(movies);
    debouncedUpdateSessionRef.current?.(movies);
  };

  const handleStartMovieNight = async (e: React.FormEvent) => {
    e.preventDefault();
    if (username.trim()) {
      setIsLoading(true);
      setSessionError('');
      
      try {
        const response = await createSession(username.trim());
        if (response.success && response.session) {
          localStorage.setItem('frameRateUsername', username.trim());
          router.push(`/${response.session.code}`);
          return;
        }
        setSessionError(response.error || 'Failed to create session');
      } catch (error) {
        setSessionError('Failed to create session');
      }
      
      setIsLoading(false);
    }
  };

  const handleJoinWatchParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (username.trim() && joinCode.trim()) {
      setIsLoading(true);
      setSessionError('');
      
      try {
        const response = await joinSession(joinCode.trim().toUpperCase(), username.trim());
        if (response.success && response.session) {
          localStorage.setItem('frameRateUsername', username.trim());
          router.push(`/${response.session.code}`);
          return;
        }
        setSessionError(response.error || 'Failed to join session');
      } catch (error) {
        setSessionError('Failed to join session');
      }
      
      setIsLoading(false);
    }
  };

  const copySessionCode = async () => {
    try {
      const shareableUrl = `${window.location.origin}/${sessionCode}`;
      await navigator.clipboard.writeText(shareableUrl);
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 2000);
    } catch (err) {
    }
  };

  const loadMovieExtras = async ({ id }: Movie) => {
    const [letterboxdRating, details] = await Promise.all([
      getLetterboxdRating(id),
      getMovieDetails(id)
    ]);
    const addExtras = (movies: Movie[]) => movies.map(movie => movie.id === id
      ? { ...movie, letterboxdRating, runtime: details?.runtime, director: details?.director }
      : movie
    );

    setSearchResults(addExtras);

    const hasExtras = letterboxdRating || details?.runtime;
    const isNominatedWithout = myMoviesRef.current.some(
      movie => movie.id === id && !movie.letterboxdRating && !movie.runtime
    );
    if (hasExtras && isNominatedWithout && !isVotingLockedRef.current) {
      editMyMovies(addExtras(myMoviesRef.current));
    }
  };

  const handleSearch = async (query: string) => {
    searchAbortRef.current.abort();
    searchAbortRef.current = new AbortController();
    const { signal } = searchAbortRef.current;
    setIsLoadingMore(false);

    if (!query.trim()) {
      setIsLoading(false);
      setSearchResults([]);
      setCachedRawResults([]);
      setCurrentPage(1);
      setTotalPages(0);
      setHasMoreResults(false);
      return;
    }

    setIsLoading(true);
    setCachedRawResults([]);
    setCurrentPage(1);

    try {
      const results = await searchMovies(query, 1, signal);
      // Cache all raw results from this page
      setCachedRawResults(results.results);
      setTotalPages(results.total_pages);

      const firstMovies = results.results.slice(0, 5);
      setSearchResults(firstMovies);
      firstMovies.forEach(loadMovieExtras);

      // Check if there are more results available (either in cache or more pages)
      setHasMoreResults(results.results.length > 5 || results.total_pages > 1);
    } catch (error) {
      if (signal.aborted) return;
      setSearchResults([]);
      setCachedRawResults([]);
    }
    setIsLoading(false);
  };

  const loadMoreResults = async () => {
    const { signal } = searchAbortRef.current;
    if (!searchQuery.trim() || isLoadingMore || signal.aborted) return;

    setIsLoadingMore(true);
    const currentlyShown = searchResults.length;

    try {
      let rawResults = [...cachedRawResults];

      // If we need more results than we have cached, fetch the next page
      if (currentlyShown + 5 > rawResults.length && currentPage < totalPages) {
        const nextPage = currentPage + 1;
        const results = await searchMovies(searchQuery, nextPage, signal);
        rawResults = [...rawResults, ...results.results];
        setCachedRawResults(rawResults);
        setCurrentPage(nextPage);
      }

      // Get the next 5 movies we haven't shown yet
      const nextMovies = rawResults.slice(currentlyShown, currentlyShown + 5);

      if (nextMovies.length > 0) {
        setSearchResults(prev => [...prev, ...nextMovies]);
        nextMovies.forEach(loadMovieExtras);

        // Check if there are more results (in cache or more pages to fetch)
        const newTotal = currentlyShown + nextMovies.length;
        setHasMoreResults(rawResults.length > newTotal || currentPage < totalPages);
      } else {
        setHasMoreResults(false);
      }
    } catch (error) {
      if (signal.aborted) return;
    }

    setIsLoadingMore(false);
  };

  const activeSessionCode = sessionData?.code;

  const saveMoviesToSession = useCallback(async (movies: Movie[]) => {
    if (activeSessionCode) {
      try {
        const response = await updateMovies(activeSessionCode, username, movies);
        if (!response.success) {
          console.warn('Failed to save nominations:', response.error);
        }
      } catch (error) {
        console.warn('Failed to save nominations:', error);
      }
      // Only clear the sync guard if no newer edit happened while saving,
      // so an SSE echo of this save can't revert a fresher local order
      if (movies === myMoviesRef.current) {
        hasPendingMovieSaveRef.current = false;
      }
    }
  }, [activeSessionCode, username]);

  // The debounced saver owns a timer, so an effect owns its lifecycle:
  // recreated when the save callback changes, cancelled on cleanup

  useEffect(() => {
    const debounced = debounce(saveMoviesToSession, 1000);
    debouncedUpdateSessionRef.current = debounced;
    return () => {
      debouncedUpdateSessionRef.current = null;
      debounced.cancel();
    };
  }, [saveMoviesToSession]);

  const handleVoteClick = async () => {
    if (sessionData) {
      if (sessionData.votingPhase === 'ranking') {
        setIsLoading(true);
        setSessionError('');
        try {
          debouncedUpdateSessionRef.current?.cancel();
          hasPendingMovieSaveRef.current = false;

          const saveResponse = await updateMovies(sessionData.code, username, myMoviesRef.current);
          if (!saveResponse.success) {
            setSessionError(saveResponse.error || 'Failed to save rankings');
            setIsLoading(false);
            return;
          }
          if (saveResponse.session) {
            setSessionData(saveResponse.session);
          }

          const response = await startVoting(sessionData.code, username);
          if (response.success) {
            setSessionData(response.session);
            setShowVotingModal(true);
          } else {
            setSessionError(response.error || 'Failed to start voting');
          }
        } catch (error) {
          setSessionError('Failed to start voting');
        }
        setIsLoading(false);
      } else {
        setShowVotingModal(true);
      }
    }
  };

  const handleSessionUpdate = (updatedSession: Session) => {
    setSessionData(updatedSession);
  };

  const canStartSessionVoting = sessionData ? canStartVoting(sessionData) : false;
  const canUseVotingButton = sessionData
    ? (sessionData.votingPhase === 'ranking' ? canStartSessionVoting : true)
    : false;
  const isVotingLocked = sessionData ? sessionData.votingPhase !== 'ranking' : false;
  useEffect(() => {
    isVotingLockedRef.current = isVotingLocked;
  }, [isVotingLocked]);

  const addToMyList = (movie: Movie) => {
    if (isVotingLocked) return;

    if (!myMoviesRef.current.some(m => m.id === movie.id)) {
      editMyMovies([...myMoviesRef.current, movie]);
    }
  };

  const removeFromMyList = (movieId: number) => {
    if (isVotingLocked) return;

    editMyMovies(myMoviesRef.current.filter(m => m.id !== movieId));
  };

  const moveMovie = (fromIndex: number, toIndex: number) => {
    if (isVotingLocked) return;

    const updatedMovies = [...myMoviesRef.current];
    const [removed] = updatedMovies.splice(fromIndex, 1);
    updatedMovies.splice(toIndex, 0, removed);
    editMyMovies(updatedMovies);
  };

  const isInMyList = (movieId: number) => {
    return myMovies.some(m => m.id === movieId);
  };

  const toggleDescription = (movieId: number) => {
    setExpandedDescriptions(prev => {
      const newSet = new Set(prev);
      if (newSet.has(movieId)) {
        newSet.delete(movieId);
      } else {
        newSet.add(movieId);
      }
      return newSet;
    });
  };

  const handleExitSession = async () => {
    if (sessionData) {
      try {
        await leaveSession(sessionData.code, username);
      } catch (error) {
      }
    }

    // Keep the stored username: leaving is cheap and rejoining via the
    // session link should just work
    router.push('/');
  };

  const onSearchQueryChange = useEffectEvent(handleSearch);

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      onSearchQueryChange(searchQuery);
    }, 300);
    return () => {
      clearTimeout(timeoutId);
      searchAbortRef.current.abort();
    };
  }, [searchQuery]);

  // SSE: Real-time session updates via Redis pub/sub
  useEffect(() => {
    if (!sessionCode) return;

    const eventSource = new EventSource(`/api/sessions/${sessionCode}/stream`);

    eventSource.onmessage = (event) => {
      try {
        const session: Session = JSON.parse(event.data);
        setSessionData(session);

        // Sync local movie list if it changed elsewhere
        const myParticipant = session.participants.find(p => p.username === username);
        if (
          myParticipant &&
          !hasPendingMovieSaveRef.current &&
          JSON.stringify(myParticipant.movies) !== JSON.stringify(myMoviesRef.current)
        ) {
          replaceMyMovies(myParticipant.movies);
        }
      } catch {
        // Ignore parse errors (e.g., heartbeat comments)
      }
    };

    eventSource.addEventListener('session-expired', () => {
      setSessionError('Session expired');
      eventSource.close();
    });

    eventSource.onerror = () => {
      // EventSource will auto-reconnect, but if it keeps failing we could fall back to polling
      // For now, just let it retry
    };

    return () => eventSource.close();
  }, [sessionCode, username]);

  // Fetch each participant's watchlist once; badges appear as results land.
  // Failures resolve to [] and aren't retried — this is decoration, not state.
  useEffect(() => {
    if (!sessionData) return;

    sessionData.participants.forEach(participant => {
      if (requestedWatchlistsRef.current.has(participant.username)) return;
      requestedWatchlistsRef.current.add(participant.username);

      getLetterboxdWatchlist(participant.username, sessionData.code).then(slugs => {
        if (slugs.length > 0) {
          setWatchlists(prev => ({ ...prev, [participant.username]: slugs }));
        }
      });
    });
  }, [sessionData]);

  const watchlistSets = useMemo(
    () => new Map(Object.entries(watchlists).map(([user, slugs]) => [user, new Set(slugs)])),
    [watchlists]
  );

  // Participants who have this movie on their Letterboxd watchlist
  const getWatchlistedBy = useCallback((movie: Movie) => {
    const slug = filmSlugFromUrl(movie.letterboxdRating?.filmUrl);
    if (!slug || !sessionData) return [];
    return sessionData.participants.filter(p => watchlistSets.get(p.username)?.has(slug));
  }, [sessionData, watchlistSets]);

  const votingPhase = sessionData?.votingPhase;
  const autoOpenedPhaseRef = useRef<string | null>(null);

  // Auto-open the voting modal once per phase transition; the user can
  // dismiss it and reopen via the sidebar button without it snapping back
  useEffect(() => {
    if (!votingPhase) return;

    const votingPhases = ['vetoing', 'finalRanking', 'results'];

    if (votingPhases.includes(votingPhase) && autoOpenedPhaseRef.current !== votingPhase) {
      autoOpenedPhaseRef.current = votingPhase;
      setShowVotingModal(true);
    }
  }, [votingPhase]);

  const [isFromJoinUrl, setIsFromJoinUrl] = useState(false);
  const [joinNotice, setJoinNotice] = useState('');

  useEffect(() => {
    const joinParam = searchParams.get('join');
    if (!joinParam || !/^[A-Z]{4}$/.test(joinParam)) return;

    const controller = new AbortController();

    // Validate that the session exists before pre-filling
    fetch(`/api/sessions/${joinParam}`, { signal: controller.signal })
      .then(res => res.json())
      .then(data => {
        if (data.success) {
          setJoinCode(joinParam);
          setIsFromJoinUrl(true);
          // Advisory only — the server is the authority on submit. New
          // joins are rejected mid-vote, but existing players can rejoin.
          if (data.session?.votingPhase && data.session.votingPhase !== 'ranking') {
            setJoinNotice('Voting has already started — players who nominated before it started can rejoin.');
          }
        } else {
          window.history.replaceState({}, '', '/');
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        window.history.replaceState({}, '', '/');
      });

    return () => {
      controller.abort();
      setJoinCode(current => current === joinParam ? '' : current);
      setIsFromJoinUrl(false);
      setJoinNotice('');
    };
  }, [searchParams]);

  if (!initialSessionData) {
    return (
      <main className="h-screen h-dvh flex items-start sm:items-center justify-center p-4 sm:p-8 bg-gradient-to-br from-black to-gray-900 overflow-hidden overscroll-none">
        <div className="max-w-md w-full flex flex-col justify-start sm:justify-center pt-4 sm:pt-0 pb-4 sm:pb-0 min-h-0 max-h-full overflow-hidden">
          <div className="text-center mb-4 sm:mb-8">
            <Link
              href="/"
              className="text-3xl sm:text-4xl font-bold text-white hover:text-gray-300 transition-colors"
            >
              🎞️ Frame Rate
            </Link>
          </div>
          
          <div className="space-y-3 sm:space-y-6 flex-shrink-0">
            <div>
              <input
                type="text"
                placeholder="letterboxd username"
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                maxLength={32}
                className="w-full p-4 bg-gray-900 border-2 border-gray-700 text-white rounded-lg focus:outline-none focus:border-orange-400 focus:ring-1 focus:ring-orange-400 font-mono text-center lowercase placeholder:text-gray-500 placeholder:normal-case"
                aria-label="Letterboxd username"
                required
              />
              <p className="mt-2 text-xs text-gray-500 text-center">
                lowercase letters, numbers, and underscores only
              </p>
            </div>

            {sessionError && (
              <div className="p-3 bg-red-900 border border-red-700 rounded-lg text-red-300 text-sm">
                {sessionError}
              </div>
            )}

            {joinNotice && !sessionError && (
              <div className="p-3 bg-yellow-900 border border-yellow-700 rounded-lg text-yellow-300 text-sm">
                {joinNotice}
              </div>
            )}

            <div className="space-y-3 sm:space-y-4">
              {!isFromJoinUrl && (
                <form onSubmit={handleStartMovieNight}>
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white p-3 sm:p-4 rounded-lg transition-colors font-semibold"
                  >
                    {isLoading ? '⏳ Creating...' : '🎬 Start Movie Night'}
                  </button>
                </form>
              )}
              
              <form onSubmit={handleJoinWatchParty} className="space-y-3">
                <input
                  type="text"
                  placeholder="Enter 4-letter code"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
                  maxLength={4}
                  className="w-full p-3 border border-gray-700 bg-gray-900 text-white rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-center font-mono text-lg tracking-wider"
                  aria-label="Session code to join"
                  required
                />
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white p-3 sm:p-4 rounded-lg transition-colors font-semibold"
                >
                  {isLoading ? '⏳ Joining...' : '🍿 Join Watch Party'}
                </button>
              </form>
            </div>
          </div>
          
          <div className="mt-6 sm:mt-12">
            <a 
              href="https://github.com/dragland" 
              target="_blank" 
              rel="noopener noreferrer"
              className="w-full flex items-center justify-center space-x-3 p-3 sm:p-4 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors font-semibold"
            >
              <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"/>
              </svg>
              <span>@dragland</span>
            </a>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="h-screen h-dvh flex overflow-hidden">
      <button
        onClick={() => setSidebarOpen(!sidebarOpen)}
        className="md:hidden fixed top-4 right-4 z-50 bg-blue-500 text-white p-2 rounded-lg shadow-lg"
      >
        {sidebarOpen ? '✕' : (
          <div className="flex items-center space-x-1">
            {sessionData && (
              <ProfilePicture 
                username={username}
                profilePicture={sessionData.participants.find(p => p.username === username)?.profilePicture}
                size="sm"
              />
            )}
            <span>🍿 {sessionData && sessionData.participants.length > 1 ? sessionData.participants.length : ''}</span>
            {sessionCode && (
              <span className="text-xs font-mono bg-green-600 px-1 rounded">
                {sessionCode}
              </span>
            )}
          </div>
        )}
      </button>

      <div className="flex-1 flex flex-col min-w-0">
        <div className="flex-shrink-0 p-4 sm:p-6 md:p-8 md:pr-4 border-b border-gray-800">
          <div className="flex justify-between items-center mb-6">
            <div className="flex items-center space-x-3 sm:space-x-4 min-w-0">
              <button
                onClick={handleExitSession}
                className="text-2xl sm:text-3xl font-bold text-white truncate hover:text-gray-300 transition-colors"
              >
                🎞️ Frame Rate
              </button>
              {sessionCode && (
                <button
                  onClick={copySessionCode}
                  className={`hidden sm:flex items-center space-x-2 px-3 py-1 rounded-full transition-colors cursor-pointer flex-shrink-0 ${
                    justCopied 
                      ? 'bg-green-700' 
                      : 'bg-green-900 hover:bg-green-800'
                  }`}
                  title={justCopied ? 'Copied link!' : 'Click to copy shareable link'}
                >
                  <code className="font-mono text-sm font-bold text-green-300 tracking-wider">
                    {sessionCode}
                  </code>
                  <span className="text-green-400">
                    {justCopied ? '✓' : '📎'}
                  </span>
                </button>
              )}
            </div>
            <a
              href={`https://letterboxd.com/${username}/`}
              target="_blank"
              rel="noopener noreferrer"
              title={`${username} on Letterboxd`}
              className="hidden md:flex items-center space-x-2 font-mono text-orange-400 hover:text-orange-300 hover:underline transition-colors flex-shrink-0"
            >
              {sessionData && (
                <ProfilePicture
                  username={username}
                  profilePicture={sessionData.participants.find(p => p.username === username)?.profilePicture}
                  size="sm"
                />
              )}
              <span>{username}</span>
            </a>
          </div>

          <div>
            <input
              type="text"
              placeholder="Search for movies..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full p-3 border border-gray-700 bg-gray-800 text-white rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              aria-label="Search for movies"
            />
          </div>
        </div>

        <div className="flex-1 p-4 sm:p-6 md:p-8 md:pr-4 overflow-y-auto relative">
          {sessionError && (
            <div className="mb-4 p-3 bg-red-900 border border-red-700 rounded-lg text-red-300 text-sm flex items-center justify-between">
              <span>{sessionError}</span>
              <button
                onClick={() => setSessionError('')}
                className="ml-3 text-red-400 hover:text-red-200"
                aria-label="Dismiss error"
              >
                ✕
              </button>
            </div>
          )}

          {isLoading && (
            <div className="text-center py-8">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto"></div>
            </div>
          )}

          <BackgroundInstructions 
            isVisible={!searchQuery.trim() && searchResults.length === 0 && !isLoading}
            sessionCode={sessionCode}
            onCopySessionCode={copySessionCode}
            justCopied={justCopied}
          />

          <div className="movie-grid">
            {searchResults.map((movie) => (
              <MovieCard
                key={movie.id}
                movie={movie}
                onAdd={() => addToMyList(movie)}
                onRemove={() => removeFromMyList(movie.id)}
                isInList={isInMyList(movie.id)}
                isExpanded={expandedDescriptions.has(movie.id)}
                onToggleDescription={() => toggleDescription(movie.id)}
                disabled={isVotingLocked}
                watchlistedBy={getWatchlistedBy(movie)}
              />
            ))}
            
            {hasMoreResults && (
              <div className="movie-card flex items-center justify-center">
                <button
                  onClick={loadMoreResults}
                  disabled={isLoadingMore}
                  className="w-full h-full flex flex-col items-center justify-center space-y-4 text-gray-400 hover:text-white hover:bg-gray-800 transition-colors border-2 border-dashed border-gray-600 hover:border-gray-500 rounded-lg min-h-[400px]"
                >
                  {isLoadingMore ? (
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500"></div>
                  ) : (
                    <>
                      <div className="text-4xl">💿</div>
                      <div className="text-center">
                        <div className="font-semibold">Load More</div>
                      </div>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className={`
        fixed md:relative top-0 right-0 h-full h-dvh w-80 sm:w-96 bg-gray-900 shadow-xl border-l border-gray-800 z-40
        transform transition-transform duration-300 ease-in-out flex-shrink-0
        ${sidebarOpen ? 'translate-x-0' : 'translate-x-full md:translate-x-0'}
      `}>
        <div className="p-4 sm:p-6 h-full overflow-y-auto flex flex-col">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-bold text-white">
              🍿 Movie Night {sessionData && sessionData.participants.length > 1 ? `(${sessionData.participants.length})` : ''}
            </h2>
            <button
              onClick={() => setSidebarOpen(false)}
              className="md:hidden text-gray-500 dark:text-gray-400 hover:text-gray-700 hover:dark:text-gray-200"
            >
              ✕
            </button>
          </div>

          {sessionCode && (
            <div className="md:hidden mb-4">
              <button
                onClick={copySessionCode}
                className={`w-full flex items-center justify-center space-x-2 px-3 py-2 rounded-lg transition-colors cursor-pointer ${
                  justCopied 
                    ? 'bg-green-700' 
                    : 'bg-green-900 hover:bg-green-800'
                }`}
                title={justCopied ? 'Copied link!' : 'Click to copy shareable link'}
              >
                <code className="font-mono text-sm font-bold text-green-300 tracking-wider">
                  {sessionCode}
                </code>
                <span className="text-green-400">
                  {justCopied ? '✓' : '📎'}
                </span>
              </button>
            </div>
          )}

          <div className="flex-1 min-h-0">
            <div className="space-y-3 mb-6">
              {myMovies.map((movie, index) => (
                <DraggableMovieItem
                  key={movie.id}
                  movie={movie}
                  index={index}
                  onRemove={() => removeFromMyList(movie.id)}
                  onMove={moveMovie}
                  showDivider={index === 1 && myMovies.length > 2}
                  isVotingLocked={isVotingLocked}
                />
              ))}
              {myMovies.length === 0 && (
                <div className="text-center py-8">
                  <p className="text-gray-400 mb-2">No nominations yet</p>
                  <p className="text-gray-500 text-sm">Search for movies to add your top picks</p>
                </div>
              )}
            </div>

            {sessionData && (
              <div className="mb-6">
                <div className="space-y-4">
                  {sessionData.participants
                    .filter(participant => participant.username !== username)
                    .map((participant) => (
                    <div key={participant.username} className="border-l-2 border-gray-700 pl-3">
                      <a
                        href={`https://letterboxd.com/${participant.username}/`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${participant.username} on Letterboxd`}
                        className="flex items-center space-x-2 mb-1 w-fit py-1 hover:text-orange-300 hover:underline transition-colors"
                      >
                        <ProfilePicture
                          username={participant.username}
                          profilePicture={participant.profilePicture}
                          size="sm"
                        />
                        <h4 className="font-medium text-sm text-white">
                          {participant.username}
                        </h4>
                      </a>
                      {participant.movies.length > 0 ? (
                        <div className="space-y-1">
                          {participant.movies.slice(0, 2).map((movie, index) => (
                            <div 
                              key={movie.id} 
                              className={`text-xs text-gray-600 dark:text-gray-400 flex items-center justify-between ${
                                movie.letterboxdRating ? 'cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-600 p-1 -m-1 rounded' : ''
                              }`}
                              onClick={() => {
                                if (movie.letterboxdRating) {
                                  window.open(movie.letterboxdRating.filmUrl, '_blank');
                                }
                              }}
                            >
                              <div className="flex items-center space-x-2 flex-1 min-w-0">
                                <span className="text-orange-500">#{index + 1}</span>
                                <span className="truncate">{movie.title}</span>
                                <div className="text-gray-400 text-xs space-x-1 flex-shrink-0">
                                  {movie.release_date?.split('-')[0] && (
                                    <span>{movie.release_date.split('-')[0]}</span>
                                  )}
                                  {movie.runtime && <span>• {formatRuntime(movie.runtime)}</span>}
                                </div>
                              </div>
                              <div className="flex items-center space-x-1 text-xs flex-shrink-0">
                                {movie.letterboxdRating ? (
                                  <span className="text-green-600 dark:text-green-400">
                                    ⭐{movie.letterboxdRating.rating.toFixed(1)}
                                  </span>
                                ) : (
                                  <span className="text-gray-400 dark:text-gray-500">⭐N/A</span>
                                )}
                                <span className="text-yellow-600 dark:text-yellow-400">
                                  {Math.round(movie.vote_average * 10)}%
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-xs text-gray-400 dark:text-gray-500 italic">
                          No movies yet
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            
            {sessionData && (sessionData.participants.length >= 2 || sessionData.votingPhase !== 'ranking') && (
              <div>
                {sessionError && (
                  <p className="text-red-400 text-sm mb-2 text-center">{sessionError}</p>
                )}
                <button
                  onClick={handleVoteClick}
                  disabled={!canUseVotingButton}
                  className={`w-full p-4 rounded-lg font-semibold transition-colors ${
                    canUseVotingButton
                      ? (sessionData?.votingPhase === 'ranking' ? 'bg-blue-500 hover:bg-blue-600 text-white' : 'bg-green-500 hover:bg-green-600 text-white')
                      : 'bg-gray-300 dark:bg-gray-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
                  }`}
                >
                  {sessionData?.votingPhase === 'ranking' && canUseVotingButton && '🔒 Lock Votes'}
                  {sessionData?.votingPhase === 'vetoing' && '🔒 Join Voting'}
                  {sessionData?.votingPhase === 'finalRanking' && '🔒 Final Rankings'}
                  {sessionData?.votingPhase === 'results' && '🏆 See Results'}
                  {sessionData?.votingPhase === 'ranking' && !canUseVotingButton && (
                    myMovies.length < 2 ? 'Need 2 nominations' : 'Waiting for everyone\'s top 2'
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {sidebarOpen && (
        <div
          className="md:hidden fixed inset-0 bg-black bg-opacity-50 z-30"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {showVotingModal && sessionData && (
        <VotingModal
          session={sessionData}
          username={username}
          getWatchlistedBy={getWatchlistedBy}
          onClose={() => setShowVotingModal(false)}
          onSessionUpdate={handleSessionUpdate}
        />
      )}
    </main>
  );
} 
