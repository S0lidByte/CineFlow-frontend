import type { components } from "../../../providers/riven";
import type { BatchSession, Container, FileMapping, ParsedTitleData } from "../../../types";

export interface ScrapeActionResult {
    data?: unknown;
    error?: unknown;
}

export interface ManualScrapeActions {
    selectFiles: () => Promise<ScrapeActionResult>;
    updateAttributes?: () => Promise<ScrapeActionResult>;
    complete: () => Promise<ScrapeActionResult>;
}

export type SessionActionRequestBody = components["schemas"]["SessionActionRequest"];
export type AutoScrapeRequestBody = components["schemas"]["AutoScrapeRequest"];
export type FileDataPayload =
    | components["schemas"]["DebridFile"]
    | components["schemas"]["ShowFileData"];

export function getActionError(error: unknown, fallback: string): string {
    if (typeof error === "string" && error.trim()) {
        return error;
    }
    if (typeof error === "object" && error !== null) {
        const errorObject = error as Record<string, unknown>;
        if (typeof errorObject.detail === "string") return errorObject.detail;
        if (typeof errorObject.message === "string") return errorObject.message;
        const serialized = JSON.stringify(error);
        if (serialized && serialized !== "{}") return serialized;
    }
    return fallback;
}

function requireActionSuccess(result: ScrapeActionResult, fallback: string): void {
    if (result.error || !result.data) {
        throw new Error(getActionError(result.error, fallback));
    }
}

export function parseFileId(value: string | number | undefined): number {
    if (value === undefined || value === null) {
        throw new Error("File ID is undefined or null");
    }
    const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
    if (Number.isNaN(parsed)) {
        throw new Error(`Invalid file ID: ${value}`);
    }
    return parsed;
}

function parseNumericFileId(value: number | string | null | undefined): number | null {
    if (typeof value === "number") {
        return Number.isInteger(value) && value >= 0 ? value : null;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
        const parsed = Number.parseInt(value.trim(), 10);
        return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
    }
    return null;
}

export function createFileMapping(
    file: {
        file_id?: number | string | null;
        filename?: string | null;
        filesize?: number | null;
        download_url?: string | null;
    },
    parsed: ParsedTitleData | undefined,
    fallbackIdx: number
): FileMapping {
    const episodes = Array.isArray(parsed?.episodes)
        ? parsed.episodes.filter(
              (ep): ep is number => typeof ep === "number" && Number.isInteger(ep) && ep >= 0
          )
        : [];
    const numericId = parseNumericFileId(file.file_id);
    const hasNumericFileId = numericId !== null;
    const filename = file.filename ?? "";
    const fileId = hasNumericFileId
        ? String(numericId)
        : filename
          ? `idless-${fallbackIdx}:${filename}`
          : `idless-${fallbackIdx}`;

    return {
        file_id: fileId,
        hasNumericFileId,
        filename,
        filesize: file.filesize ?? 0,
        season:
            typeof parsed?.seasons?.[0] === "number" && Number.isInteger(parsed.seasons[0])
                ? parsed.seasons[0]
                : undefined,
        episode: episodes[0],
        episodes: episodes.length > 0 ? episodes : undefined,
        download_url: file.download_url ?? undefined
    };
}

export function syncEpisodeInput(mapping: FileMapping, rawValue: string): void {
    const trimmed = rawValue.trim();
    if (!trimmed) {
        mapping.episode = undefined;
        mapping.episodes = undefined;
        return;
    }
    const parsed = Number(trimmed);
    if (Number.isInteger(parsed) && parsed >= 0) {
        mapping.episode = parsed;
        mapping.episodes = [parsed];
    } else {
        mapping.episode = undefined;
        mapping.episodes = undefined;
    }
}

export function resolveMappingEpisodes(mapping: FileMapping): number[] {
    if (mapping.episodes && mapping.episodes.length > 0) {
        const normalized = Array.from(
            new Set(
                mapping.episodes.filter(
                    (ep): ep is number => typeof ep === "number" && Number.isInteger(ep) && ep >= 0
                )
            )
        );
        if (normalized.length > 0) {
            return normalized;
        }
    }
    return typeof mapping.episode === "number" &&
        Number.isInteger(mapping.episode) &&
        mapping.episode >= 0
        ? [mapping.episode]
        : [];
}

function buildDebridFile(mapping: FileMapping): components["schemas"]["DebridFile"] {
    const fileId = mapping.hasNumericFileId !== false ? parseFileId(mapping.file_id) : null;
    return {
        file_id: fileId,
        filename: mapping.filename,
        filesize: mapping.filesize,
        download_url: mapping.download_url ?? undefined
    };
}

export function buildSelectionContainer(mappings: FileMapping[]): Container {
    const container: Container = {};
    for (const mapping of mappings) {
        const debridFile = buildDebridFile(mapping);
        const preferredKey =
            debridFile.file_id !== null
                ? String(debridFile.file_id)
                : mapping.filename || mapping.file_id;
        let containerKey = preferredKey;
        if (containerKey in container) {
            const baseFallback = mapping.file_id || preferredKey;
            containerKey = baseFallback;
            let collisionIndex = 1;
            while (containerKey in container) {
                containerKey = `${baseFallback}:${collisionIndex}`;
                collisionIndex += 1;
            }
        }
        container[containerKey] = debridFile;
    }
    return container;
}

export function buildFileDataPayload(
    mappings: FileMapping[],
    mediaType: "movie" | "tv"
): FileDataPayload | null {
    if (mediaType === "movie") {
        const mapping = mappings[0];
        return mapping ? buildDebridFile(mapping) : null;
    }

    const showData: components["schemas"]["ShowFileData"] = {};
    for (const mapping of mappings) {
        if (
            typeof mapping.season !== "number" ||
            !Number.isInteger(mapping.season) ||
            mapping.season < 0
        ) {
            continue;
        }
        const episodes = resolveMappingEpisodes(mapping);
        if (episodes.length === 0) {
            continue;
        }
        const seasonKey = String(mapping.season);
        if (!showData[seasonKey]) {
            showData[seasonKey] = {};
        }
        const debridFile = buildDebridFile(mapping);
        for (const ep of episodes) {
            showData[seasonKey][String(ep)] = debridFile;
        }
    }

    return Object.keys(showData).length > 0 ? showData : null;
}

export function canCompleteMappings(mappings: FileMapping[], mediaType: "movie" | "tv"): boolean {
    if (mappings.length === 0) {
        return false;
    }
    if (mediaType === "movie") {
        return true;
    }
    return mappings.every(
        (mapping) =>
            typeof mapping.season === "number" &&
            Number.isInteger(mapping.season) &&
            mapping.season >= 0 &&
            resolveMappingEpisodes(mapping).length > 0
    );
}

export async function resolveMappingsFromStartSession(
    sessionData: components["schemas"]["StartSessionResponse"],
    postParseTitles: (filenames: string[]) => Promise<{
        data?: { data?: Record<string, unknown>[] } | null;
        error?: unknown;
    }>
): Promise<FileMapping[]> {
    if (sessionData.parsed_files && sessionData.parsed_files.length > 0) {
        return sessionData.parsed_files.map((file, idx) =>
            createFileMapping(file, file.parsed_metadata as ParsedTitleData, idx)
        );
    }

    const containerFiles = sessionData.containers?.files ?? [];
    if (containerFiles.length === 0) {
        return [];
    }

    const filenames = containerFiles
        .map((f) => f.filename)
        .filter((name): name is string => typeof name === "string" && name.length > 0);
    if (filenames.length === 0) {
        return [];
    }

    const parseResult = await postParseTitles(filenames);
    requireActionSuccess(parseResult, "Failed to parse container filenames");
    const parsedList = Array.isArray(parseResult.data?.data) ? parseResult.data.data : [];

    let parseIdx = 0;
    return containerFiles.map((file, idx) => {
        const parsed =
            typeof file.filename === "string" && file.filename.length > 0
                ? (parsedList[parseIdx++] as ParsedTitleData | undefined)
                : undefined;
        return createFileMapping(file, parsed, idx);
    });
}

export async function runManualScrapeActions(actions: ManualScrapeActions): Promise<void> {
    const selected = await actions.selectFiles();
    requireActionSuccess(selected, "Failed to select files");

    if (actions.updateAttributes) {
        const updated = await actions.updateAttributes();
        requireActionSuccess(updated, "Failed to attach selected files to the media item");
    }

    const completed = await actions.complete();
    requireActionSuccess(completed, "Failed to complete the manual scrape session");
}

export async function runBatchScrapeSessions(params: {
    sessions: BatchSession[];
    mediaType: "movie" | "tv";
    postAction: (sessionId: string, body: SessionActionRequestBody) => Promise<ScrapeActionResult>;
    onProgress?: (current: number, total: number, message: string) => void;
    onError?: (session: BatchSession, err: unknown) => void;
}): Promise<{ succeeded: number; failed: number }> {
    const { sessions, mediaType, postAction, onProgress, onError } = params;
    let succeeded = 0;
    let failed = 0;

    for (let i = 0; i < sessions.length; i++) {
        const session = sessions[i];
        onProgress?.(i + 1, sessions.length, `Processing ${i + 1}/${sessions.length}`);

        if (session.status === "completed") {
            succeeded++;
            continue;
        }

        try {
            if (!canCompleteMappings(session.mappings, mediaType)) {
                throw new Error("Incomplete file mappings for session");
            }
            const container = buildSelectionContainer(session.mappings);
            const fileDataPayload = buildFileDataPayload(session.mappings, mediaType);

            await runManualScrapeActions({
                selectFiles: () =>
                    postAction(session.sessionId, {
                        action: "select_files",
                        files: container
                    }),
                updateAttributes: fileDataPayload
                    ? () =>
                          postAction(session.sessionId, {
                              action: "update_attributes",
                              file_data: fileDataPayload
                          })
                    : undefined,
                complete: () =>
                    postAction(session.sessionId, {
                        action: "complete"
                    })
            });

            session.status = "completed";
            session.error = undefined;
            succeeded++;
        } catch (e) {
            onError?.(session, e);
            session.status = "error";
            session.error = e instanceof Error ? e.message : "Unknown error";
            failed++;
        }
    }

    return { succeeded, failed };
}

export async function submitAutoScrape(
    postAutoScrape: (body: AutoScrapeRequestBody) => Promise<ScrapeActionResult>,
    body: AutoScrapeRequestBody
): Promise<string> {
    const result = await postAutoScrape(body);
    requireActionSuccess(result, "Failed to start auto scrape");
    const dataObj =
        typeof result.data === "object" && result.data !== null
            ? (result.data as Record<string, unknown>)
            : null;
    if (dataObj && typeof dataObj.message === "string" && dataObj.message) {
        return dataObj.message;
    }
    return "Media item requested successfully!";
}
