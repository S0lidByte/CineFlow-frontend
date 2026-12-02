import { expect, test } from "vitest";
import { resolveItemHref, searchLibraryItems } from "$lib/components/navigation/command-center";
import { resolveId } from "$lib/services/resolver";

test("resolveItemHref routes TMDB TV, library shows, seasons, and episodes to valid /tv routes with indexer and deep-link params", () => {
    expect(
        resolveItemHref({
            id: 1399,
            title: "Game of Thrones",
            year: 2011,
            media_type: "tv",
            category: "tmdb"
        })
    ).toBe("/details/media/1399/tv");

    expect(
        resolveItemHref({
            id: "121361",
            riven_id: 10,
            title: "Game of Thrones",
            year: 2011,
            media_type: "show",
            indexer: "tvdb",
            category: "library"
        })
    ).toBe("/details/media/121361/tv?indexer=tvdb");

    expect(
        resolveItemHref({
            id: "1399",
            riven_id: 11,
            title: "Game of Thrones",
            year: 2011,
            media_type: "show",
            indexer: "tmdb",
            category: "library"
        })
    ).toBe("/details/media/1399/tv");

    expect(
        resolveItemHref({
            id: "121361",
            riven_id: 12,
            title: "Season 2",
            year: 2012,
            media_type: "season",
            indexer: "tvdb",
            season_number: 2,
            category: "library"
        })
    ).toBe("/details/media/121361/tv?indexer=tvdb&season=2");

    expect(
        resolveItemHref({
            id: "121361",
            riven_id: 13,
            title: "Winter Is Coming",
            year: 2011,
            media_type: "episode",
            indexer: "tvdb",
            season_number: 1,
            episode_number: 4,
            category: "library"
        })
    ).toBe("/details/media/121361/tv?indexer=tvdb&season=1&episode=4");

    expect(
        resolveItemHref({
            id: "157336",
            riven_id: 42,
            title: "Interstellar",
            year: 2014,
            media_type: "movie",
            indexer: "tmdb",
            category: "library"
        })
    ).toBe("/details/media/157336/movie");
});

test("searchLibraryItems preserves season/episode numbers and falls back to TMDB parent IDs when TVDB IDs are absent", async () => {
    const mockFetch: typeof fetch = async () =>
        new Response(
            JSON.stringify({
                items: [
                    {
                        id: "101",
                        type: "episode",
                        title: "Pilot",
                        tmdb_id: null,
                        tvdb_id: null,
                        parent_ids: { tvdb_id: "81189", tmdb_id: "1396" },
                        season_number: 1,
                        episode_number: 1,
                        aired_at: "2008-01-20",
                        state: "Completed"
                    },
                    {
                        id: "102",
                        type: "show",
                        title: "TMDB Only Show",
                        tmdb_id: "999001",
                        tvdb_id: null,
                        aired_at: "2024-05-01",
                        state: "Indexed"
                    }
                ]
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
        );

    const results = await searchLibraryItems("pilot", undefined, mockFetch);
    expect(results).toHaveLength(2);
    expect(results[0].riven_id).toBe(101);
    expect(results[0].indexer).toBe("tvdb");
    expect(results[0].season_number).toBe(1);
    expect(results[0].episode_number).toBe(1);
    expect(resolveItemHref(results[0])).toBe(
        "/details/media/81189/tv?indexer=tvdb&season=1&episode=1"
    );

    expect(results[1].indexer).toBe("tmdb");
    expect(results[1].id).toBe("999001");
    expect(resolveItemHref(results[1])).toBe("/details/media/999001/tv");
});

test("tmdb->tvdb resolver rejects unverified direct /series/{tmdbId} collisions (C2)", async () => {
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
        const url = input instanceof Request ? input.url : String(input);
        requestedUrls.push(url);

        if (url.includes("/3/tv/1399/external_ids")) {
            return new Response(JSON.stringify({ id: 1399, tvdb_id: null }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
            });
        }
        if (url.includes("/search/remoteid/1399")) {
            return new Response(JSON.stringify({ status: "success", data: [] }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
            });
        }
        if (url.includes("/series/1399")) {
            return new Response(
                JSON.stringify({
                    status: "success",
                    data: { id: 1399, name: "Unrelated 1980s Series" }
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        }

        return new Response(JSON.stringify({}), { status: 404 });
    };

    const result = await resolveId({
        from: "tmdb",
        to: "tvdb",
        id: 1399,
        mediaType: "tv",
        tvdbToken: "test-token",
        customFetch: mockFetch
    });

    expect(result.resolved).toBe(false);
    expect(requestedUrls.some((url) => url.includes("/series/1399"))).toBe(false);
});

test("tmdb->tvdb resolver succeeds via TMDB external_ids or TVDB /search/remoteid and rejects invalid IDs", async () => {
    const extResult = await resolveId({
        from: "tmdb",
        to: "tvdb",
        id: 1399,
        mediaType: "tv",
        customFetch: async () =>
            new Response(JSON.stringify({ id: 1399, tvdb_id: 121361 }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
            })
    });
    expect(extResult).toEqual({ id: 121361, resolved: true });

    const remoteIdResult = await resolveId({
        from: "tmdb",
        to: "tvdb",
        id: 1396,
        mediaType: "tv",
        tvdbToken: "tok",
        customFetch: async (input) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes("/3/tv/1396/external_ids")) {
                return new Response(JSON.stringify({ id: 1396, tvdb_id: null }), {
                    status: 200,
                    headers: { "Content-Type": "application/json" }
                });
            }
            return new Response(
                JSON.stringify({ status: "success", data: [{ series: { id: "81189" } }] }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        }
    });
    expect(remoteIdResult).toEqual({ id: 81189, resolved: true });

    const badIdResult = await resolveId({
        from: "tmdb",
        to: "tvdb",
        id: "not-a-number",
        mediaType: "tv",
        customFetch: async () => new Response("{}", { status: 500 })
    });
    expect(badIdResult).toEqual({ id: "not-a-number", resolved: false });
});
