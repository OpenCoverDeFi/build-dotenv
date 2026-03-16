import { describe, it, expect, vi, beforeEach } from "vitest";

import { fetchSsmValues, type SsmMapping } from "../src/ssm.js";

vi.mock("../src/logger.js", () => ({
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const sendMock = vi.fn();

vi.mock("@aws-sdk/client-ssm", () => ({
    SSMClient: class {
        send = sendMock;
    },
    GetParametersCommand: class {
        constructor(public input: unknown) {}
    },
}));

describe("fetchSsmValues", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("returns empty array for no mappings", async () => {
        expect(await fetchSsmValues("myapp", [])).toEqual([]);
    });

    it("fetches and returns params keyed by envKey", async () => {
        sendMock.mockResolvedValueOnce({
            Parameters: [
                { Name: "myapp-db-password", Value: "secret123" },
                { Name: "myapp-api-key", Value: "key456" },
            ],
            InvalidParameters: [],
        });

        const mappings: SsmMapping[] = [
            { envKey: "DATABASE_URL", paramName: "db-password" },
            { envKey: "API_KEY", paramName: "api-key" },
        ];

        const result = await fetchSsmValues("myapp", mappings);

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

        const mappings: SsmMapping[] = [{ envKey: "BAD", paramName: "bad-param" }];

        await expect(fetchSsmValues("myapp", mappings)).rejects.toThrow("Invalid SSM parameters: myapp-bad-param");
    });

    it("batches requests in groups of 10", async () => {
        const mappings: SsmMapping[] = Array.from({ length: 12 }, (_, i) => ({
            envKey: `KEY_${i}`,
            paramName: `key-${i}`,
        }));

        sendMock.mockResolvedValueOnce({
            Parameters: Array.from({ length: 10 }, (_, i) => ({
                Name: `myapp-key-${i}`,
                Value: `val-${i}`,
            })),
            InvalidParameters: [],
        });
        sendMock.mockResolvedValueOnce({
            Parameters: Array.from({ length: 2 }, (_, i) => ({
                Name: `myapp-key-${10 + i}`,
                Value: `val-${10 + i}`,
            })),
            InvalidParameters: [],
        });

        const result = await fetchSsmValues("myapp", mappings);

        expect(sendMock).toHaveBeenCalledTimes(2);
        expect(result).toHaveLength(12);
        expect(result.find((p) => p.key === "KEY_0")?.value).toBe("val-0");
        expect(result.find((p) => p.key === "KEY_11")?.value).toBe("val-11");
    });

    it("returns empty value for missing parameters", async () => {
        sendMock.mockResolvedValueOnce({
            Parameters: [],
            InvalidParameters: [],
        });

        const mappings: SsmMapping[] = [{ envKey: "MISSING", paramName: "missing" }];

        const result = await fetchSsmValues("myapp", mappings);

        expect(result).toEqual([]);
    });
});
