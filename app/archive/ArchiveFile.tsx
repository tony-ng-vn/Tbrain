"use client";

import { useRef, useState } from "react";
import { verifiedPost } from "@/lib/graph-client";
import { fileTransfer, selectPassage } from "@/lib/archive-file.mjs";

type Source = {id:string,kind:string,label:string};
const field = {display:"block",width:"100%",padding:10,marginBottom:14,fontSize:16};
const button = {padding:"10px 14px",margin:"4px 8px 4px 0"};

export default function ArchiveFile({sources,enabled}:{sources:Source[],enabled:boolean}) {
  const [text,setText] = useState("");
  const [packet,setPacket] = useState("");
  const [source,setSource] = useState("");
  const [identity,setIdentity] = useState("");
  const [platform,setPlatform] = useState("");
  const [passage,setPassage] = useState("");
  const [reflection,setReflection] = useState("");
  const [status,setStatus] = useState("");
  const [busy,setBusy] = useState(false);
  const area=useRef<HTMLTextAreaElement>(null);

  async function load(file: File) {
    setBusy(true);
    setText(""); setPacket(""); setPassage(""); setReflection("");
    setSource(""); setIdentity(""); setPlatform(""); setStatus("");
    try {
      if (file.size>4194304) throw Error("Choose a file of at most 4 MiB.");
      const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      if (/\.json$/i.test(file.name)) {
        const data=JSON.parse(raw);
        if (data?.format!=="tbrain.transfer.v1") throw Error();
        setPacket(JSON.stringify(data));
      } else {
        if (!raw.trim()) throw Error();
        setText(raw);
      }
    } catch {
      setStatus("Choose a nonempty UTF-8 backup or a Tbrain transfer JSON file of at most 4 MiB.");
    } finally {setBusy(false);}
  }

  function select(set:(value:string)=>void) {
    const el=area.current!;
    const selected=selectPassage(text,el.selectionStart,el.selectionEnd);
    if (!selected.trim()) return setStatus("Highlight a passage in the file first.");
    set(selected);
    setStatus("");
  }

  function preview() {
    try {
      setPacket(JSON.stringify(fileTransfer(text,source,identity,platform,passage,reflection)));
      setStatus("");
    } catch {setStatus("Choose a source, enter a stable identity and platform, and select the entry.");}
  }

  async function approve() {
    setBusy(true); setStatus("");
    try {
      const res=await verifiedPost("/api/ingest",{method:"POST",body:packet,
        headers:{"Content-Type":"application/json","x-fuzzy-brain-sync":"1"}});
      if (res.status===401) return setStatus("Sign in again, then retry the identical transfer.");
      const result=await res.json();
      if (!res.ok && result.error) return setStatus(result.error);
      if (!res.ok || !result.receipt_id || !result.output) throw Error();
      setStatus(result.output);
      setPacket(""); setText(""); setPassage(""); setReflection("");
    } catch {
      setStatus("No receipt confirmed. Keep your transfer and retry it unchanged.");
    } finally {setBusy(false);}
  }

  function download() {
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([packet],{type:"application/json"}));
    link.download="tbrain-transfer.json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }

  const oversize=new Blob([packet]).size>4194304;
  return <>
    {!enabled && <p>Imports are paused. Keep a private copy and retry the identical file later.</p>}
    <input aria-label="Choose archive file" type="file" accept=".json,.txt,.md" disabled={busy}
      onChange={e=>{const file=e.target.files?.[0]; e.target.value=""; if(file) void load(file);}}/>
    {text && !packet && <>
      <p>Use this for a new entry. For retries, use the original transfer JSON.</p>
      <label>Authorized source<select style={field} value={source} onChange={e=>setSource(e.target.value)}>
        <option value="">Choose a source</option>
        {sources.map(s=><option key={s.id} value={s.id}>{s.label} ({s.kind})</option>)}
      </select></label>
      <label>Platform<input style={field} value={platform} onChange={e=>setPlatform(e.target.value)}/></label>
      <label>Stable conversation or backup identifier<input style={field} value={identity} onChange={e=>setIdentity(e.target.value)}/></label>
      <p>Highlight the entry, then select any assistant reflection separately.
        The entry keeps its exact text and an unknown speaker. The reflection stays provisional.</p>
      <textarea ref={area} readOnly aria-label="Backup text" rows={14} style={field} value={text}/>
      <button style={button} onClick={()=>select(setPassage)}>Use selection as entry</button>
      <button style={button} onClick={()=>select(setReflection)}>Use as assistant reflection</button>
      {reflection && <button style={button} onClick={()=>setReflection("")}>Clear reflection</button>}
      <p>{passage.length} entry characters and {reflection.length} reflection characters selected.</p>
      <button style={button} onClick={preview}>Review transfer</button>
    </>}
    {packet && <>
      <p>Review all content before signing. This adds unratified evidence only. Keep the JSON until you verify the receipt.</p>
      <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",unicodeBidi:"plaintext",background:"#141722",padding:18}}>{JSON.stringify(JSON.parse(packet),null,2)}</pre>
      {oversize && <p>The complete transfer exceeds 4 MiB. Choose a smaller source.</p>}
      {text && <button disabled={busy} style={button} onClick={()=>{setPacket(""); setStatus("");}}>Edit selection</button>}
      <button style={button} onClick={download}>Download transfer</button>
      <button style={button} disabled={busy || !enabled || oversize} onClick={approve}>{busy?"Checking receipt...":"Approve with passkey"}</button>
    </>}
    <p role="status" style={{overflowWrap:"anywhere"}}>{status}</p>
  </>;
}
