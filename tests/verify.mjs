// Rehearse migrations, builds and the full suite without using any caller database.
import {createHash,randomBytes} from "node:crypto";
import {makeClient} from "../scripts/brain.mjs";
import {fixture} from "./helpers/tbrain-fixture.mjs";
import {mkdtemp} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {emptyTestDatabase} from "./helpers/tbrain-database.mjs";
import {runChecks} from "./helpers/verify.mjs";
import {connectionEnvironment} from "../scripts/tbrain-backup.mjs";

const url=process.env.DATABASE_URL_DEV;
async function isolated(run,check) {
  const database=await emptyTestDatabase(url);
  try {
    const env={...process.env,DATABASE_URL:database.url,DATABASE_URL_DEV:database.url,BRAIN_SCHEMA:"brain_dev"};
    delete env.TBRAIN_BACKUP_TEST_SOURCE_URL;
    delete env.TBRAIN_BACKUP_TEST_TARGET_URL;
    delete env.TBRAIN_RANK_SHADOW;
    for (const script of ["migrate","tbrain-migrate","scale-migrate","export-pages-migrate"]) {
      await run(process.execPath,["scripts/"+script+".mjs"],env);
    }
    await check(env);
  } finally {await database.close();}
}

async function hostedSmoke(run,env) {
  const token=randomBytes(32).toString("base64url");
  const client=makeClient({connectionString:env.DATABASE_URL});
  await client.connect();
  try {
    await client.query("create schema tbrain_access; create table tbrain_access.grants(digest text,expires timestamptz,revoked boolean,client_id text)");
    await client.query("insert into tbrain_access.grants values($1,'infinity',false,'chatgpt')",
      [createHash("sha256").update(token).digest("hex")]);
    await client.query("insert into brain_dev.sources(id,kind,label) values($1,'synthetic','smoke')",[fixture().source_id]);
    await run(process.execPath,["tests/hosted-smoke.mjs"],{...env,TBRAIN_SMOKE_TOKEN:token});
    if ((await client.query("select 1 from brain_dev.archive_records")).rowCount) throw Error("Preparation committed an archive");
  } finally {await client.end();}
}

async function verify() {
  if (!["localhost","127.0.0.1","::1"].includes(connectionEnvironment(url).PGHOST)) {
    throw new Error("Verification requires a loopback DATABASE_URL_DEV.");
  }
  const dir=await mkdtemp(join(tmpdir(),"tbrain-verify-"));
  console.log("Verification logs in "+dir);
  await runChecks(dir,{
    // npm test discovers every test:tbrain file, including the backup round trip.
    full:run=>isolated(run,async env=>{
      const source=await emptyTestDatabase(url,true);
      try {
        const target=await emptyTestDatabase(url,true);
        try {
          await run("npm",["test"],{...env,TBRAIN_BACKUP_TEST_SOURCE_URL:source.url,
            TBRAIN_BACKUP_TEST_TARGET_URL:target.url});
        } finally {await target.close();}
      } finally {await source.close();}
    }),
    app:run=>isolated(run,async env=>{
      await run("npm",["run","lint"],env);
      await run("npm",["run","typecheck"],env);
      await run("cargo",["build","--release","--locked","--example","rank-shadow"],env);
      await run(process.execPath,["--test","tests/agent-ranking.test.mjs"],{...env,TBRAIN_RANK_SHADOW:"1"});
      await run("npm",["run","build"],env);
      await hostedSmoke(run,env);
    }),
  });
}
verify().catch(error=>{console.error(error.message);process.exitCode=1;});
