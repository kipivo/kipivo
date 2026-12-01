import { afterAll, beforeAll } from "bun:test";
import { dropTestDatabaseTemplate, prepareTestDatabaseTemplate } from "./database";

beforeAll(prepareTestDatabaseTemplate, 15_000);
afterAll(dropTestDatabaseTemplate);
