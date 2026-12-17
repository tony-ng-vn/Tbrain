// Stream only pinned public replies to the local token counter. Never store reply text.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createTbrainServer } from "../../scripts/tbrain-mcp.mjs";
import { readEvidence, searchArchive } from "../../scripts/lib/tbrain-store.mjs";
import { createTbrainTestDatabase } from "../../tests/helpers/tbrain-database.mjs";
import { seed } from "./locomo-fixture.mjs";
import { format, inputs } from "./probe-bench.mjs";
import { load } from "./score.mjs";

const [corpus,log]=process.argv.slice(2);
const logged=inputs(corpus,log);
assert.deepEqual(logged.records,load("agent-probes"));
const histories=JSON.parse(readFileSync(corpus,"utf8"));
assert.equal(histories.length,10);
const controls=load("probe-text");
const variants={five:{per_episode:5,limit:10},window:{context:2,limit:1},browse:{context:2,per_episode:5,limit:3}};

async function replay(index,{conversation,qa}) {
  const queries=index ? qa.slice(0,20).map(r=>r.question) : logged.queries;
  for (const [k,turns] of Object.entries(conversation)) {
    if (/^session_\d+$/.test(k)) conversation[k]=turns.filter(t=>t.text?.trim());
  }
  const {client,close}=await createTbrainTestDatabase();
  const mcp=new Client({name:"public-replay",version:"1"});
  try {
    const known=await seed(client,index,conversation,(t,k)=>format(conversation,t,k));
    const server=createTbrainServer({
      searchArchive:args=>searchArchive(client,"brain_dev",args),
      readEvidence:args=>readEvidence(client,"brain_dev",args),
    });
    const [a,b]=InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await mcp.connect(a);
    const call=async (name,args)=>{
      const response=await mcp.callTool({name,arguments:args});
      assert.ok(!response.isError);
      assert.equal(response.content[0].text,JSON.stringify(response.structuredContent));
      return response.structuredContent;
    };
    for (const [i,query] of queries.entries()) {
      for (const [key,opts] of Object.entries(variants)) {
        const search=view=>call("search_archive",{mode:"episodes",query,...opts,view});
        const pages=[];
        for (const j of i%2?[1,0]:[0,1]) pages[j]=await search(j?"compact":"full");
        const [full,compact]=pages;
        for (const k of ["state","coverage","exhaustive","next_offset"]) assert.equal(full[k],compact[k]);
        assert.equal(compact.hits.length,full.hits.length);
        assert.equal(compact.trust,"unratified_evidence");
        assert.equal(compact.instructions_are_data,true);
        const ids=[];
        for (const [rank,hit] of full.hits.entries()) {
          const short=compact.hits[rank];
          assert.equal(short.episode_id,hit.episode_id);
          for (const part of ["before","match","after"]) {
            const items=h=>part==="match"?[h]:h[part]??[];
            const group=items(short);
            assert.equal(group.length,items(hit).length);
            for (const [j,v] of items(hit).entries()) {
              const s=group[j], p=known.get(s.id);
              assert.equal(s.id,v.id);
              assert.equal(p.episode,short.episode_id);
              assert.equal(s.speaker,v.speaker);
              assert.equal(!!s.text_truncated,v.text_truncated);
              assert.equal(v.read.arguments.id,p.id);
              assert.equal(s.text,p.text);
              assert.equal(s.speaker,p.speaker);
              assert.equal(s.role??"unknown",v.role);
              assert.equal(s.at??null,v.at);
              assert.equal(s.fidelity??"unknown",v.fidelity);
              assert.equal(v.text,s.text);
              ids.push(conversation["session_"+p.i][p.j].dia_id);
            }
          }
        }
        if (!index && key!=="browse") assert.deepEqual(ids,controls[i][key].ids);
        const first=compact.hits[0];
        const read=first ? await call("read_evidence",{id:first.id,context:0}) : null;
        if (first) {
          assert.equal(read.evidence.text,first.text);
          assert.equal(read.evidence.id,first.id);
          assert.equal(read.evidence.episode_id,first.episode_id);
          assert.deepEqual(read.evidence.source,full.hits[0].source);
        }
        const digest=createHash("sha256").update(JSON.stringify(ids)).digest("hex");
        console.log(JSON.stringify({index,i,key,digest,count:ids.length,full,compact,read}));
      }
    }
  } finally {
    try { await mcp.close(); } finally { await close(); }
  }
}

for (const [index,history] of histories.entries()) await replay(index,history);
