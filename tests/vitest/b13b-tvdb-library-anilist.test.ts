import { afterEach, describe, expect, test, vi } from "vitest";

const { mockTvdbPost, mockTvdbGet, mockTmdbGet, mockRivenGet, mockAnilistTrending } = vi.hoisted(
    () => ({
        mockTvdbPost: vi.fn(),
        mockTvdbGet: vi.fn(),
        mockTmdbGet: vi.fn(),
        mockRivenGet: vi.fn(),
        mockAnilistTrending: vi.fn()
    })
);

vi.mock("$env/dynamic/private", () => ({
    env: {
        BACKEND_URL: "http://backend.local",
        BFF_API_KEY: "0123456789abcdef0123456789abcdef",
        ACTOR_CONTEXT_SECRET: "test-actor-secret"
    }
}));

vi.mock("$lib/server/db", () => ({
    db: {}
}));

vi.mock("drizzle-orm/better-sqlite3/migrator", () => ({
    migrate: vi.fn()
}));

vi.mock("$lib/server/auth", () => ({
    auth: {
        api: {
            getSession: vi.fn(async () => null)
        }
    }
}));

vi.mock("$lib/providers", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../src/lib/providers")>();
    return {
        ...actual,
        default: {
            tvdb: {
                POST: mockTvdbPost,
                GET: mockTvdbGet
            },
            tmdb: {
                GET: mockTmdbGet
            },
            riven: {
                GET: mockRivenGet
            }
        }
    };
});

vi.mock("$lib/server/providers", () => ({
    default: {
        tmdb: {
            GET: mockTmdbGet
        }
    }
}));

vi.mock("$lib/providers/anilist", () => ({
    getTrendingWithStatus: mockAnilistTrending
}));

import { searchTmdbCatalog } from "../../src/lib/components/navigation/command-center";
import { handleTVDBCookie } from "../../src/hooks.server";
import {
    _resetAniListCircuit,
    GET as getAnilistTrending
} from "../../src/routes/(protected)/api/anilist/trending/+server";
import { GET as getScrapeStream } from "../../src/routes/(protected)/api/scrape_stream/+server";
import { GET as getTvdbSearch } from "../../src/routes/(protected)/api/tvdb/search/+server";
import { load as loadLibrary } from "../../src/routes/(protected)/library/+page.server";

afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    _resetAniListCircuit();
});

describe("Batch B13b Gate 1 regressions", () => {
    test("H7: /api/tvdb/search supports non-series types and with_genres/without_genres filtering", async () => {
        mockTvdbGet.mockResolvedValueOnce({
            data: {
                data: [
                    {
                        tvdb_id: "1001",
                        name: "Dune",
                        type: "movie",
                        year: "2021",
                        genres: ["Sci-Fi", "Adventure"]
                    },
                    {
                        tvdb_id: "1002",
                        name: "Dune Horror Cut",
                        type: "movie",
                        year: "2021",
                        genres: ["Sci-Fi", "Horror"]
                    },
                    {
                        tvdb_id: "2001",
                        name: "Dune Prophecy",
                        type: "series",
                        year: "2024",
                        genres: ["Sci-Fi"]
                    }
                ],
                links: { total_items: 3 }
            }
        });

        const res = await getTvdbSearch({
            fetch: globalThis.fetch,
            locals: { user: { id: "u1" }, session: { id: "s1" } } as never,
            cookies: { get: () => "tvdb-tok" } as never,
            url: new URL(
                "http://localhost/api/tvdb/search?query=Dune&type=movie&with_genres=Sci-Fi&without_genres=Horror"
            )
        } as never);

        const body = await res.json();
        expect(body.results).toHaveLength(1);
        expect(body.results[0]).toMatchObject({
            id: "1001",
            title: "Dune",
            media_type: "movie",
            indexer: "tvdb"
        });
    });

    test("NEW-H6: hooks.server clears expired cachedTvdbToken on TVDB login failure", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));

        mockTvdbPost.mockResolvedValueOnce({
            data: { data: { token: "stale-tvdb-token" } }
        });

        const setCookies1: Array<{ name: string; value: string }> = [];
        await handleTVDBCookie({
            event: {
                route: { id: "/(public)" },
                url: new URL("http://localhost/"),
                request: new Request("http://localhost/"),
                locals: {},
                fetch: globalThis.fetch,
                cookies: {
                    get: () => undefined,
                    set: (name: string, value: string) => setCookies1.push({ name, value })
                }
            } as never,
            resolve: async () => new Response("ok")
        });
        expect(setCookies1).toEqual([{ name: "tvdb_cookie", value: "stale-tvdb-token" }]);

        // Advance past 29-day TVDB_TOKEN_TTL_MS so cachedTvdbToken is expired
        vi.setSystemTime(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));
        mockTvdbPost.mockResolvedValueOnce({ error: { message: "TVDB down" } });

        const setCookies2: Array<{ name: string; value: string }> = [];
        await handleTVDBCookie({
            event: {
                route: { id: "/(public)" },
                url: new URL("http://localhost/"),
                request: new Request("http://localhost/"),
                locals: {},
                fetch: globalThis.fetch,
                cookies: {
                    get: () => undefined,
                    set: (name: string, value: string) => setCookies2.push({ name, value })
                }
            } as never,
            resolve: async () => new Response("ok")
        });
        expect(setCookies2).toEqual([]);

        // Next request within 5-minute outage debounce must NOT receive the expired token
        const setCookies3: Array<{ name: string; value: string }> = [];
        await handleTVDBCookie({
            event: {
                route: { id: "/(public)" },
                url: new URL("http://localhost/"),
                request: new Request("http://localhost/"),
                locals: {},
                fetch: globalThis.fetch,
                cookies: {
                    get: () => undefined,
                    set: (name: string, value: string) => setCookies3.push({ name, value })
                }
            } as never,
            resolve: async () => new Response("ok")
        });
        expect(setCookies3).toEqual([]);
    });

    test("NEW-M2: /library load retains shows without tvdb_id using tmdb_id or riven_id fallback", async () => {
        mockRivenGet.mockResolvedValueOnce({
            data: {
                items: [
                    {
                        id: 10,
                        type: "show",
                        title: "TMDB Only Show",
                        tvdb_id: null,
                        tmdb_id: "1399",
                        state: "Indexed"
                    },
                    {
                        id: 11,
                        type: "show",
                        title: "Riven ID Only Show",
                        tvdb_id: null,
                        tmdb_id: null,
                        state: "Requested"
                    }
                ],
                page: 1,
                total_pages: 1,
                limit: 20,
                total_items: 2
            }
        });

        const data = (await loadLibrary({
            locals: {
                user: { id: "u1", role: "admin" },
                session: { id: "s1" },
                backendUrl: "http://backend.local",
                apiKey: "k"
            },
            url: new URL("http://localhost/library"),
            fetch: globalThis.fetch
        } as never)) as { items: Array<Record<string, unknown>> };

        expect(data.items).toHaveLength(2);
        expect(data.items[0]).toMatchObject({ id: "1399", indexer: "tmdb", riven_id: 10 });
        expect(data.items[1]).toMatchObject({ id: "11", indexer: "riven", riven_id: 11 });
    });

    test("NEW-M2: /api/anilist/trending returns consistent results schema for AniList and TMDB fallback", async () => {
        mockAnilistTrending.mockResolvedValueOnce({
            success: true,
            data: {
                data: {
                    Page: {
                        media: [
                            {
                                id: 16498,
                                title: { english: "Attack on Titan", romaji: "Shingeki" },
                                coverImage: { large: "https://img/aot.jpg" },
                                format: "TV",
                                seasonYear: 2013
                            }
                        ]
                    }
                }
            }
        });

        const primaryRes = await getAnilistTrending({
            fetch: globalThis.fetch,
            locals: { user: { id: "u1" }, session: { id: "s1" } } as never,
            url: new URL("http://localhost/api/anilist/trending?page=1")
        } as never);
        const primaryBody = await primaryRes.json();
        expect(primaryBody.source).toBe("anilist");
        expect(Array.isArray(primaryBody.results)).toBe(true);
        expect(primaryBody.results[0]).toMatchObject({
            id: 16498,
            title: "Attack on Titan",
            indexer: "anilist"
        });
        expect(primaryBody.data?.Page?.media).toHaveLength(1);

        // Fallback response also keeps unified schema
        mockAnilistTrending.mockResolvedValueOnce({
            success: false,
            isOutage: true,
            status: 503,
            error: "Unavailable"
        });
        mockTmdbGet.mockResolvedValueOnce({
            data: {
                page: 1,
                total_pages: 2,
                total_results: 1,
                results: [
                    {
                        id: 85937,
                        name: "Demon Slayer",
                        first_air_date: "2019-04-06",
                        poster_path: "/ds.jpg"
                    }
                ]
            }
        });

        const fallbackRes = await getAnilistTrending({
            fetch: globalThis.fetch,
            locals: { user: { id: "u1" }, session: { id: "s1" } } as never,
            url: new URL("http://localhost/api/anilist/trending?page=1")
        } as never);
        const fallbackBody = await fallbackRes.json();
        expect(fallbackBody.source).toBe("tmdb_fallback");
        expect(fallbackBody.results).toHaveLength(1);
        expect(fallbackBody.data?.Page?.media).toHaveLength(1);
    });

    test("NEW-M2: searchTmdbCatalog preserves transformed TV item title instead of Untitled", async () => {
        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.includes("/api/tmdb/search/movie")) {
                return new Response(JSON.stringify({ results: [] }), { status: 200 });
            }
            return new Response(
                JSON.stringify({
                    results: [
                        {
                            id: 95396,
                            title: "Severance",
                            media_type: "tv",
                            year: 2022,
                            first_air_date: "2022-02-18",
                            poster_path: "https://image.tmdb.org/t/p/w342/sev.jpg"
                        }
                    ]
                }),
                { status: 200 }
            );
        };

        const items = await searchTmdbCatalog("Severance", undefined, mockFetch);
        expect(items).toHaveLength(1);
        expect(items[0].title).toBe("Severance");
    });

    test("NEW-M2: /api/scrape_stream aborts upstream fetch immediately when SSE stream cancels", async () => {
        let capturedSignal: AbortSignal | undefined;
        const origFetch = globalThis.fetch;
        globalThis.fetch = vi.fn((_input, init) => {
            capturedSignal = init?.signal ?? undefined;
            return new Promise<Response>((_resolve, reject) => {
                capturedSignal?.addEventListener("abort", () => {
                    const err = new Error("Aborted");
                    err.name = "AbortError";
                    reject(err);
                });
            });
        }) as typeof fetch;

        try {
            const res = await getScrapeStream({
                locals: { user: { id: "u1", role: "user" }, session: { id: "s1" } } as never,
                url: new URL("http://localhost/api/scrape_stream?item_id=1"),
                request: new Request("http://localhost/api/scrape_stream?item_id=1")
            } as never);

            // Yield briefly so start() enters pending fetch()
            await Promise.resolve();
            await Promise.resolve();
            expect(capturedSignal).toBeDefined();
            expect(capturedSignal?.aborted).toBe(false);

            await res.body?.cancel();
            await Promise.resolve();
            expect(capturedSignal?.aborted).toBe(true);
        } finally {
            globalThis.fetch = origFetch;
        }
    });
});
