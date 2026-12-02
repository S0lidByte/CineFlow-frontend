import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import type { BatchSession } from "../../src/lib/types";
import {
    buildFileDataPayload,
    buildSelectionContainer,
    canCompleteMappings,
    createFileMapping,
    getActionError,
    resolveMappingsFromStartSession,
    runBatchScrapeSessions,
    runManualScrapeActions,
    submitAutoScrape,
    syncEpisodeInput
} from "../../src/lib/components/media/riven/manual-scrape-actions";

test("successful cached manual download runs select, update, then complete", async () => {
    const calls: string[] = [];
    await runManualScrapeActions({
        selectFiles: async () => {
            calls.push("select");
            return { data: { message: "selected" } };
        },
        updateAttributes: async () => {
            calls.push("update");
            return { data: { message: "updated" } };
        },
        complete: async () => {
            calls.push("complete");
            return { data: { message: "completed" } };
        }
    });
    expect(calls).toEqual(["select", "update", "complete"]);
});

test("a returned select_files error stops before update and complete", async () => {
    const update = vi.fn(async () => ({ data: { message: "updated" } }));
    const complete = vi.fn(async () => ({ data: { message: "completed" } }));
    await expect(
        runManualScrapeActions({
            selectFiles: async () => ({ error: { detail: "provider rejected selected files" } }),
            updateAttributes: update,
            complete
        })
    ).rejects.toThrow("provider rejected selected files");
    expect(update).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
});

test("an empty select_files result stops before subsequent actions", async () => {
    const update = vi.fn(async () => ({ data: { message: "updated" } }));
    const complete = vi.fn(async () => ({ data: { message: "completed" } }));
    await expect(
        runManualScrapeActions({
            selectFiles: async () => ({}),
            updateAttributes: update,
            complete
        })
    ).rejects.toThrow("Failed to select files");
    expect(update).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
});

test("an update_attributes error stops before complete", async () => {
    const complete = vi.fn(async () => ({ data: { message: "completed" } }));
    await expect(
        runManualScrapeActions({
            selectFiles: async () => ({ data: { message: "selected" } }),
            updateAttributes: async () => ({ error: { message: "media mapping failed" } }),
            complete
        })
    ).rejects.toThrow("media mapping failed");
    expect(complete).not.toHaveBeenCalled();
});

test("an uncached workflow can omit update_attributes and complete after selection", async () => {
    const calls: string[] = [];
    await runManualScrapeActions({
        selectFiles: async () => {
            calls.push("select");
            return { data: { message: "selected" } };
        },
        complete: async () => {
            calls.push("complete");
            return { data: { message: "completed" } };
        }
    });
    expect(calls).toEqual(["select", "complete"]);
});

test("createFileMapping preserves all episodes for multi-episode files and zero file_id", () => {
    const mapping = createFileMapping(
        {
            file_id: 0,
            filename: "Show.S01E01E02.1080p.mkv",
            filesize: 4_000_000_000
        },
        {
            seasons: [1],
            episodes: [1, 2]
        },
        99
    );

    expect(mapping.file_id).toBe("0");
    expect(mapping.season).toBe(1);
    expect(mapping.episode).toBe(1);
    expect(mapping.episodes).toEqual([1, 2]);

    const showData = buildFileDataPayload([mapping], "tv") as Record<
        string,
        Record<string, { file_id?: number | null; filename: string }>
    >;
    expect(showData["1"]["1"].filename).toBe("Show.S01E01E02.1080p.mkv");
    expect(showData["1"]["2"].filename).toBe("Show.S01E01E02.1080p.mkv");
    expect(showData["1"]["1"].file_id).toBe(0);
    expect(showData["1"]["2"].file_id).toBe(0);

    const container = buildSelectionContainer([mapping]);
    expect(container["0"].file_id).toBe(0);
});

test("canCompleteMappings rejects empty selections for both movies and TV shows", () => {
    expect(canCompleteMappings([], "movie")).toBe(false);
    expect(canCompleteMappings([], "tv")).toBe(false);
    expect(
        canCompleteMappings(
            [{ file_id: "1", filename: "ep1.mkv", filesize: 1000, season: 1, episode: 1 }],
            "tv"
        )
    ).toBe(true);
    expect(canCompleteMappings([{ file_id: "1", filename: "ep1.mkv", filesize: 1000 }], "tv")).toBe(
        false
    );
});

test("runBatchScrapeSessions calls select_files, update_attributes, and complete with sessionId and surfaces failures", async () => {
    const calls: Array<{ sessionId: string; action: string }> = [];
    const sessions: BatchSession[] = [
        {
            sessionId: "uuid-session-1",
            magnet: "magnet:?xt=urn:btih:1111",
            stream: {} as never,
            sessionData: { session_id: "uuid-session-1" } as never,
            mappings: [
                createFileMapping(
                    { file_id: 4, filename: "Show.S01E01E02.mkv", filesize: 2_000_000_000 },
                    { seasons: [1], episodes: [1, 2] },
                    0
                )
            ],
            status: "pending"
        },
        {
            sessionId: "uuid-session-2",
            magnet: "magnet:?xt=urn:btih:2222",
            stream: {} as never,
            sessionData: { session_id: "uuid-session-2" } as never,
            mappings: [
                createFileMapping(
                    { file_id: 5, filename: "Show.S01E03.mkv", filesize: 1_500_000_000 },
                    { seasons: [1], episodes: [3] },
                    0
                )
            ],
            status: "pending"
        }
    ];

    let capturedShowData: Record<string, Record<string, unknown>> | undefined;
    const result = await runBatchScrapeSessions({
        sessions,
        mediaType: "tv",
        postAction: async (sessionId, body) => {
            calls.push({ sessionId, action: body.action });
            if (body.action === "update_attributes" && sessionId === "uuid-session-1") {
                capturedShowData = body.file_data as Record<string, Record<string, unknown>>;
            }
            if (sessionId === "uuid-session-2" && body.action === "select_files") {
                return { error: { detail: "Session expired on backend" } };
            }
            return { data: { message: "ok" } };
        }
    });

    expect(calls).toEqual([
        { sessionId: "uuid-session-1", action: "select_files" },
        { sessionId: "uuid-session-1", action: "update_attributes" },
        { sessionId: "uuid-session-1", action: "complete" },
        { sessionId: "uuid-session-2", action: "select_files" }
    ]);
    expect(Object.keys(capturedShowData?.["1"] ?? {})).toEqual(["1", "2"]);
    expect(sessions[0].status).toBe("completed");
    expect(sessions[1].status).toBe("error");
    expect(sessions[1].error).toContain("Session expired on backend");
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(1);
});

test("submitAutoScrape awaits backend response and throws on error instead of fire-and-forget", async () => {
    await expect(
        submitAutoScrape(async () => ({ error: { detail: "No scrapers enabled" } }), {
            media_type: "movie"
        } as never)
    ).rejects.toThrow("No scrapers enabled");

    const ok = await submitAutoScrape(async () => ({ data: { message: "Queued auto scrape" } }), {
        media_type: "movie"
    } as never);
    expect(ok).toBe("Queued auto scrape");
});

test("item-manual-scrape uses session_id (never infohash fallback) and awaits /api/v1/scrape/auto", () => {
    const source = readFileSync(
        resolve("src/lib/components/media/riven/item-manual-scrape.svelte"),
        "utf8"
    );
    expect(source).not.toContain("sData.torrent_info?.infohash || magnet");
    expect(source).not.toContain("Fire and forget");
});

test("AllDebrid ID-less files keep file_id null, non-digit container keys, and container fallback parsing", async () => {
    const mappings = await resolveMappingsFromStartSession(
        {
            parsed_files: [],
            containers: {
                infohash: "a".repeat(40),
                files: [
                    {
                        file_id: null,
                        filename: "AllDebrid.Show.S01E01.mkv",
                        filesize: 1_500_000_000
                    },
                    {
                        file_id: null,
                        filename: "AllDebrid.Show.S01E02.mkv",
                        filesize: 1_600_000_000
                    }
                ]
            }
        } as never,
        async () => ({
            data: {
                data: [
                    { seasons: [1], episodes: [1] },
                    { seasons: [1], episodes: [2] }
                ]
            }
        })
    );

    expect(mappings).toHaveLength(2);
    expect(mappings[1].hasNumericFileId).toBe(false);

    const container = buildSelectionContainer(mappings);
    expect(Object.keys(container)).toEqual([
        "AllDebrid.Show.S01E01.mkv",
        "AllDebrid.Show.S01E02.mkv"
    ]);
    expect(container["AllDebrid.Show.S01E02.mkv"].file_id).toBeNull();

    const showData = buildFileDataPayload(mappings, "tv") as Record<
        string,
        Record<string, { file_id?: number | null }>
    >;
    expect(showData["1"]["2"].file_id).toBeNull();
});

test("syncEpisodeInput clears episodes cleanly without null elements and handles string errors", () => {
    const mapping = createFileMapping(
        { file_id: 2, filename: "Show.S01E01E02.mkv", filesize: 1000 },
        { seasons: [1], episodes: [1, 2] },
        0
    );

    syncEpisodeInput(mapping, "");
    expect(mapping.episode).toBeUndefined();
    expect(mapping.episodes).toBeUndefined();
    expect(canCompleteMappings([mapping], "tv")).toBe(false);

    syncEpisodeInput(mapping, "-3");
    expect(mapping.episode).toBeUndefined();

    syncEpisodeInput(mapping, "4");
    expect(mapping.episode).toBe(4);
    expect(mapping.episodes).toEqual([4]);
    expect(canCompleteMappings([mapping], "tv")).toBe(true);

    expect(getActionError("Upstream gateway error", "Fallback")).toBe("Upstream gateway error");
});

test("buildSelectionContainer guarantees unique keys for colliding ID-less filenames", () => {
    const mappings = [
        createFileMapping({ file_id: null, filename: "idless-2:x", filesize: 100 }, undefined, 0),
        createFileMapping({ file_id: null, filename: "x", filesize: 200 }, undefined, 1),
        createFileMapping({ file_id: null, filename: "x", filesize: 300 }, undefined, 2)
    ];

    const container = buildSelectionContainer(mappings);
    const values = Object.values(container);

    expect(Object.keys(container)).toHaveLength(3);
    expect(values.map((entry) => entry.filesize)).toEqual([100, 200, 300]);
});
