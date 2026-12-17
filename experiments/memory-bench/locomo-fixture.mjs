import { createHash } from "node:crypto";

function uuid(label) {
  const hex=createHash("sha256").update(label).digest("hex");
  return [hex.slice(0,8),hex.slice(8,12),"4"+hex.slice(13,16),"8"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

export async function seed(client,index,conversation,format=(t)=>t.speaker+": "+(t.text||""),{vectors=true}={}) {
  const source=uuid("source-"+index);
  const sessions=[],passages=[];
  for (const key of Object.keys(conversation).filter(k=>/^session_\d+$/.test(k))) {
    const i=Number(key.slice(8)),id=uuid("episode-"+i);
    const texts=conversation[key].map(t=>format(t,key));
    sessions.push({id,raw:texts.join("\n")});
    let pos=0;
    for (const [j,text] of texts.entries()) {
      passages.push({i,j,id:uuid(i+":"+pos),episode:id,text,pos,stop:pos+text.length,speaker:conversation[key][j].speaker});
      pos+=text.length+1;
    }
  }
  if (vectors) {
    const { embedDocuments }=await import("../../scripts/lib/embeddings.mjs");
    // Batch composition can affect quantized inference.
    const sorted=passages.slice().sort((a,b)=>a.text.length-b.text.length || a.i-b.i);
    for (let i=0;i<sorted.length;i+=8) {
      const batch=sorted.slice(i,i+8);
      const vectors=await embedDocuments(batch.map(p=>p.text));
      batch.forEach((p,j)=>p.embedding=JSON.stringify(Array.from(Float32Array.from(vectors[j]))));
    }
  }
  await client.query("insert into brain_dev.sources(id,kind,label) values($1,'codex_session','LoCoMo')",[source]);
  await client.query("insert into brain_dev.episodes(id,source_id,raw) select id,$1,raw from jsonb_to_recordset($2) x(id uuid,raw text)",[source,JSON.stringify(sessions)]);
  await client.query(`insert into brain_dev.evidence(id,episode_id,quote,speaker,start_offset,end_offset,embedding)
    select id,episode,text,speaker,pos,stop,embedding::vector from jsonb_to_recordset($1)
      x(id uuid,episode uuid,text text,speaker text,pos int,stop int,embedding text)`,[JSON.stringify(passages)]);
  return new Map(passages.map(p=>[p.id,p]));
}
