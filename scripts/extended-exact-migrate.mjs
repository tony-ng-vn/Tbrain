import { runAdditiveMigration } from "./lib/additive-migration.mjs";

await runAdditiveMigration({ schemaFile: "extended-exact.sql", label: "Extended exact search" });
