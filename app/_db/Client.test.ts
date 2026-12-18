import { afterEach, describe, expect, it, vi } from "vitest";

// The app's database client under LOCAL_ONLY=1 (hosting/build.sh for a local build, the
// e2e tests): it refuses to load unless the endpoint is local and the table a
// local copy, so a local server can never write to production (.env.local
// holds real keys and the live table's name for anything left unset).
vi.mock("server-only", () => ({}));

const load = async (env: Record<string, string | undefined>) => {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v as string);
  return import("./Client");
};

describe("the database client under LOCAL_ONLY", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses a non-local endpoint, or the live or analysis table", async () => {
    for (const env of [
      { DYNAMODB_ENDPOINT: undefined, DYNAMODB_TABLE: "CityUserTable-local" },
      { DYNAMODB_ENDPOINT: "https://dynamodb.us-east-1.amazonaws.com", DYNAMODB_TABLE: "CityUserTable-local" },
      { DYNAMODB_ENDPOINT: "http://localhost:8799", DYNAMODB_TABLE: "CityUserTable-prod-2024-09-21-1-restored-2024-10-8" },
      { DYNAMODB_ENDPOINT: "http://localhost:8799", DYNAMODB_TABLE: "CityUserTable-analysis-local" },
      { DYNAMODB_ENDPOINT: "http://localhost:8799", DYNAMODB_TABLE: undefined },
    ])
      await expect(load({ LOCAL_ONLY: "1", ...env }), JSON.stringify(env)).rejects.toThrow(/LOCAL_ONLY: refusing/);
  });

  it("loads with the local endpoint and a local table", async () => {
    const m = await load({ LOCAL_ONLY: "1", DYNAMODB_ENDPOINT: "http://localhost:8799", DYNAMODB_TABLE: "CityUserTable-local" });
    expect(m.docClient).toBeDefined();
  });
});
