import { defineConfig } from "drizzle-kit";
import { existsSync } from "node:fs";

const defaultDatabasePath=existsSync("./data/investment-journal.sqlite")&&!existsSync("./data/investrace.sqlite")?"./data/investment-journal.sqlite":"./data/investrace.sqlite";

export default defineConfig({
  out: "./drizzle",
  schema: "./db/schema.ts",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env.DATABASE_PATH || defaultDatabasePath,
  },
});
