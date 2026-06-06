import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SSMClient } from "@aws-sdk/client-ssm";

import type { EnvVar } from "@/types.js";
import { fetchSsmValues } from "@/ssm.js";

vi.mock("@/logger.js", () => ({
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe("fetchSsmValues", () => {
    const sendMock = vi.fn();
    const client = { send: sendMock } as unknown as SSMClient;

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("returns empty array for no mappings", async () => {
        expect(await fetchSsmValues("myapp", [], client)).toEqual([]);
    });

    it("fetches and returns params keyed by envKey", async () => {
        sendMock.mockResolvedValueOnce({
            Parameters: [
                { Name: "myapp-db-password", Value: "secret123" },
                { Name: "myapp-api-key", Value: "key456" },
            ],
            InvalidParameters: [],
        });

        const mappings: EnvVar[] = [
            { key: "DATABASE_URL", value: "db-password" },
            { key: "API_KEY", value: "api-key" },
        ];

        const result = await fetchSsmValues("myapp", mappings, client);

        expect(result).toEqual([
            { key: "DATABASE_URL", value: "secret123" },
            { key: "API_KEY", value: "key456" },
        ]);
    });

    it("throws on invalid parameters", async () => {
        sendMock.mockResolvedValueOnce({
            Parameters: [],
            InvalidParameters: ["myapp-bad-param"],
        });

        const mappings: EnvVar[] = [{ key: "BAD", value: "bad-param" }];

        await expect(fetchSsmValues("myapp", mappings, client)).rejects.toThrow(
            "Invalid SSM parameters: myapp-bad-param",
        );
    });

    it("batches requests in groups of 10", async () => {
        const mappings: EnvVar[] = Array.from({ length: 12 }, (_, i) => ({
            key: `KEY_${String(i)}`,
            value: `key-${String(i)}`,
        }));

        sendMock.mockResolvedValueOnce({
            Parameters: Array.from({ length: 10 }, (_, i) => ({
                Name: `myapp-key-${String(i)}`,
                Value: `val-${String(i)}`,
            })),
            InvalidParameters: [],
        });
        sendMock.mockResolvedValueOnce({
            Parameters: Array.from({ length: 2 }, (_, i) => ({
                Name: `myapp-key-${String(10 + i)}`,
                Value: `val-${String(10 + i)}`,
            })),
            InvalidParameters: [],
        });

        const result = await fetchSsmValues("myapp", mappings, client);

        expect(sendMock).toHaveBeenCalledTimes(2);
        expect(result).toHaveLength(12);
        expect(result.find((e) => e.key === "KEY_0")?.value).toBe("val-0");
        expect(result.find((e) => e.key === "KEY_11")?.value).toBe("val-11");
    });

    it("throws when parameters not found", async () => {
        sendMock.mockResolvedValueOnce({
            Parameters: [],
            InvalidParameters: [],
        });

        const mappings: EnvVar[] = [{ key: "MISSING", value: "missing" }];

        await expect(fetchSsmValues("myapp", mappings, client)).rejects.toThrow(
            "SSM parameters not found: myapp-missing",
        );
    });

    it("maps multiple env keys to the same SSM parameter", async () => {
        sendMock.mockResolvedValueOnce({
            Parameters: [{ Name: "myapp-shared-secret", Value: "secret123" }],
            InvalidParameters: [],
        });

        const mappings: EnvVar[] = [
            { key: "DB_PASSWORD", value: "shared-secret" },
            { key: "CACHE_PASSWORD", value: "shared-secret" },
        ];

        const result = await fetchSsmValues("myapp", mappings, client);

        expect(result).toEqual([
            { key: "DB_PASSWORD", value: "secret123" },
            { key: "CACHE_PASSWORD", value: "secret123" },
        ]);
    });

    it("warns when parameter has missing Name or Value", async () => {
        const { logger } = await import("@/logger.js");

        sendMock.mockResolvedValueOnce({
            Parameters: [
                { Name: "myapp-good", Value: "val" },
                { Name: undefined, Value: "orphan" },
                { Name: "myapp-no-val", Value: undefined },
            ],
            InvalidParameters: [],
        });

        const mappings: EnvVar[] = [
            { key: "GOOD", value: "good" },
            { key: "BAD1", value: "bad1" },
            { key: "BAD2", value: "no-val" },
        ];

        const result = await fetchSsmValues("myapp", mappings, client);

        expect(result).toEqual([{ key: "GOOD", value: "val" }]);
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("(unknown)"));
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("myapp-no-val"));
    });

    it("throws when SSM API call fails", async () => {
        sendMock.mockRejectedValueOnce(new Error("Network error"));

        const mappings: EnvVar[] = [{ key: "FOO", value: "foo" }];

        await expect(fetchSsmValues("myapp", mappings, client)).rejects.toThrow("Network error");
    });
});
