import { runAdditiveMigration } from "./lib/additive-migration.mjs";

await runAdditiveMigration({ schemaFile: "export-pages.sql", label: "Export pages" });
