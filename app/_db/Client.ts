import "server-only";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

// DYNAMODB_ENDPOINT (e.g. http://localhost:8765) points the app at a local
// DynamoDB for previews; unset in every deployed environment.
//
// LOCAL_ONLY=1 (local-area/run.sh, the sign-up e2e tests) is a promise that
// this server never reaches production: it refuses to start unless the
// endpoint is a local one and the table a local copy. .env.local holds real
// keys and a real table name for anything left unset.
if (process.env.LOCAL_ONLY === "1") {
  const endpoint = process.env.DYNAMODB_ENDPOINT ?? "";
  const table = process.env.DYNAMODB_TABLE ?? "";
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint) || !table.endsWith("-local") || /prod|analysis/i.test(table))
    throw new Error(`LOCAL_ONLY: refusing DYNAMODB_ENDPOINT=${endpoint || "unset"} DYNAMODB_TABLE=${table || "unset"}`);
}

export const client = new DynamoDBClient({
  region: "us-east-1",
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});
export const docClient = DynamoDBDocumentClient.from(client);
