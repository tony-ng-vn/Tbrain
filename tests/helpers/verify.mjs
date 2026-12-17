import {spawn} from "node:child_process";
import {once} from "node:events";
import {open} from "node:fs/promises";
import {join} from "node:path";

export async function runChecks(dir,checks,report=console.log) {
  const names=Object.keys(checks);
  const results=await Promise.allSettled(names.map(async name=>{
    const start=performance.now();
    const log=await open(join(dir,name+".log"),"wx",0o600);
    try {
      await checks[name](async(command,args,env=process.env)=>{
        const child=spawn(command,args,{env,stdio:["ignore",log.fd,log.fd]});
        const [code,signal]=await once(child,"close");
        if (code!==0) throw new Error(command+" exited with "+(signal??code));
      });
      report(name+" passed in "+((performance.now()-start)/1000).toFixed(1)+"s");
    } catch (error) {
      await log.appendFile(String(error.message)+"\n");
      throw error;
    } finally {await log.close();}
  }));
  const failed=names.filter((_,i)=>results[i].status==="rejected");
  if (failed.length) throw new Error("Failed checks in "+dir+" for "+failed.join(", "));
}
