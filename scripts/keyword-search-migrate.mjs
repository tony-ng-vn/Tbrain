import { runAdditiveMigration } from "./lib/additive-migration.mjs";

await runAdditiveMigration({ schemaFile: "keyword-search.sql", label: "Keyword search index" });
