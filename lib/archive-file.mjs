// Browser textarea selection offsets use LF even for a CRLF source. Slice
// the original string so the selected passage keeps its original bytes.
export function selectPassage(text, start, end) {
  const lines = text.split(/(\r\n|\r|\n)/);
  function offset(pos) {
    let extra=0, index=0;
    for (const part of lines) {
      if (index>=pos) break;
      if (part==="\r\n") extra++;
      index+=part==="\r\n" ? 1 : part.length;
    }
    return pos+extra;
  }
  return text.slice(offset(start),offset(end));
}

export function fileTransfer(text,sourceId,sourceKey,platform,passage,reflection) {
  if (!sourceId || !sourceKey.trim() || !platform.trim() || !passage.trim() || !text.includes(passage) ||
      (reflection && (!reflection.trim() || !text.includes(reflection)))) throw Error("Choose the source and select exact text from the file.");
  return {
    format:"tbrain.transfer.v1",source_id:sourceId,source_key:sourceKey,revision:"1",
    source:{platform,conversation_id:null,title:null,project:null},
    coverage:{kind:"source_export",completeness:"partial",from:null,until:null,
      limitations:["Owner-selected excerpt from a supplied file. Conversation coverage and original speaker are unknown."],omissions:[]},
    original:{media_type:"text/plain",text},
    messages:[{id:null,role:"unknown",speaker:null,text:passage,at:null,fidelity:"verbatim"}],
    reflection:reflection ? {author:"assistant",status:"provisional",text:reflection,message_ordinals:[0]} : null,
    relation:null
  };
}
