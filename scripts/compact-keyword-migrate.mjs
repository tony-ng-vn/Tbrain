import { runAdditiveMigration } from "./lib/additive-migration.mjs";

await runAdditiveMigration({ schemaFile: "compact-keyword.sql", label: "Compact keyword index" });
