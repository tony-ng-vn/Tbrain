// Use each public persona as an independent archive. This checks parity,
// not answer quality. No questions or gold labels enter the evidence table.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { searchArchive } from "../../scripts/lib/tbrain-store.mjs";

const files=JSON.parse(readFileSync(new URL("data/convomem-files.json",import.meta.url)));
const sql=readFileSync(new URL("../../scripts/user-search.sql",import.meta.url),"utf8");
for (const [i,sample] of files.samples.entries()) {
  const bytes=readFileSync(join(process.argv[2],i+"-user.json"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),sample.files.user);
  const cases=JSON.parse(bytes).evidence_items;
  const {client,close}=await createTbrainTestDatabase();
  try {
    await client.query("set search_path=brain_dev,public");
    const {rows:[source]}=await client.query("insert into brain_dev.sources(kind,label) values('codex_session','Benchmark') returning id");
    const messages=new Map();
    for (const {conversations} of cases) for (const c of conversations) {
      const {rows:[episode]}=await client.query("insert into brain_dev.episodes(source_id,raw) values($1,$2) returning id",
        [source.id,c.messages.map(m=>m.text).join("\n")]);
      let pos=0;
      const turns=c.messages.map(({speaker,text})=>{
        assert.ok(["User","Assistant"].includes(speaker));
        const quote=speaker+": "+text;
        const item={quote,speaker:speaker==="User"?"tony":"assistant",pos,stop:pos+quote.length};
        pos=item.stop+1;
        return item;
      });
      const {rows}=await client.query(`insert into brain_dev.evidence(episode_id,quote,speaker,start_offset,end_offset)
        select $1,quote,speaker,pos,stop from jsonb_to_recordset($2) x(quote text,speaker text,pos int,stop int)
        returning id,start_offset`,[episode.id,JSON.stringify(turns)]);
      for (const row of rows) messages.set(row.id,turns.find(m=>m.pos===row.start_offset));
    }
    await client.query("analyze brain_dev.evidence");
    const read=query=>searchArchive(client,"brain_dev",{mode:"episodes",role:"user",query,limit:10});
    const before=[];
    for (const {question} of cases) before.push(await read(question));
    await client.query("begin");
    await client.query(sql);
    await client.query("commit");
    let citations=0;
    for (const [j,{question}] of cases.entries()) {
      const page=await read(question);
      assert.deepEqual(page,before[j]);
      for (const h of page.hits) {
        const m=messages.get(h.id);
        assert.equal(m.speaker,"tony");
        assert.equal(h.role,"user");
        assert.equal(h.text,m.quote.slice(0,4000));
        assert.equal(h.text_length,m.quote.length);
        citations++;
      }
    }
    assert.ok(citations>0);
    console.log(JSON.stringify({sample:i,questions:cases.length,messages:messages.size,citations}));
  } finally {await close();}
}
