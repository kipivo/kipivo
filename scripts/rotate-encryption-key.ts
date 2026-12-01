import { connectDb } from "@kipivo/db/factory";
import { rotateCredentials } from "../apps/api/src/integrations/rotate-credentials";

const {
  DATABASE_URL,
  OLD_KIPIVO_CREDENTIALS_SECRET,
  NEW_KIPIVO_CREDENTIALS_SECRET,
  BETTER_AUTH_SECRET,
} = process.env;
if (!DATABASE_URL || !OLD_KIPIVO_CREDENTIALS_SECRET || !NEW_KIPIVO_CREDENTIALS_SECRET) {
  throw new Error(
    "Set DATABASE_URL, OLD_KIPIVO_CREDENTIALS_SECRET and NEW_KIPIVO_CREDENTIALS_SECRET.",
  );
}
const { db, close } = connectDb(DATABASE_URL);
try {
  const totals = await rotateCredentials(
    db,
    OLD_KIPIVO_CREDENTIALS_SECRET,
    NEW_KIPIVO_CREDENTIALS_SECRET,
    BETTER_AUTH_SECRET,
  );
  console.log(JSON.stringify(totals));
} catch {
  console.error("Credential rotation failed. No changes were committed.");
  process.exitCode = 1;
} finally {
  await close().catch(() => undefined);
}
