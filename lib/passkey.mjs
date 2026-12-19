import { createHash, randomBytes } from "node:crypto";
import { generateRegistrationOptions, verifyRegistrationResponse, verifyAuthenticationResponse } from "@simplewebauthn/server";
import { cloudAuth } from "./cloud-auth.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");
const headers = {"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
const error = (message,status=403) => Response.json({error:message},{status,headers});
const rp = env => new URL(env.TBRAIN_ORIGIN).hostname;
const binding = (req,action,env) => hash(JSON.stringify([env.TBRAIN_OWNER,env.TBRAIN_ORIGIN,
  req.headers.get("cookie"),action]));

async function issue(db,req,action,env,nonce=randomBytes(32).toString("base64url")) {
  await db.query(`with cleanup as (delete from tbrain_access.challenges where expires<=now())
    insert into tbrain_access.challenges(nonce,binding) values ($1,$2)`,[nonce,binding(req,action,env)]);
  return nonce;
}

async function consume(db,req,action,env,nonce) {
  return (await db.query(`delete from tbrain_access.challenges
    where nonce=$1 and binding=$2 and expires>now()`,[nonce,binding(req,action,env)])).rowCount===1;
}

export async function requirePasskey(req,db,action,env=process.env,customChallenge=undefined) {
  const auth=cloudAuth(env);
  if (!auth.hosted) return error("Hosted owner required");
  const denied=await auth.authorize(req,db);
  if (denied) return denied;
  const key=(await db.query("select id,public_key,counter from tbrain_access.passkeys where active")).rows[0];
  if (!key) return error("Set up your owner passkey at /passkey first.",428);
  const proof=req.headers.get("x-tbrain-passkey");
  if (!proof) {
    const challenge=await issue(db,req,action,env,customChallenge);
    return Response.json({options:{challenge,rpId:rp(env),userVerification:"required",
      allowCredentials:[{type:"public-key",id:key.id}],timeout:120000}},{status:428,headers});
  }
  try {
    const {challenge,response}=JSON.parse(proof);
    if (response.id!==key.id || typeof challenge!=="string") throw Error();
    const result=await verifyAuthenticationResponse({response,expectedChallenge:challenge,
      expectedOrigin:env.TBRAIN_ORIGIN,expectedRPID:rp(env),requireUserVerification:true,
      credential:{id:key.id,publicKey:new Uint8Array(key.public_key),counter:Number(key.counter)}});
    if (!result.verified || !result.authenticationInfo.userVerified ||
        !await consume(db,req,action,env,challenge)) throw Error();
    const updated=await db.query("update tbrain_access.passkeys set counter=$1 where active and id=$2 and counter=$3",
      [result.authenticationInfo.newCounter,key.id,key.counter]);
    if (updated.rowCount!==1) throw Error();
    return null;
  } catch { return error("Passkey rejected or expired. Review again."); }
}

export async function enrollment(req,db,env=process.env) {
  const auth=cloudAuth(env);
  if (!auth.hosted) return error("Unavailable",404);
  const denied=await auth.authorize(req,db);
  if (denied) {
    if (req.method==="GET" && denied.status===401) return auth.start("/passkey");
    return denied;
  }
  if ((await db.query("select 1 from tbrain_access.passkeys where active")).rowCount)
    return new Response("Your Tbrain approval passkey is active.",{headers});
  if (req.method==="GET") {
    const options=await generateRegistrationOptions({rpName:"Tbrain",rpID:rp(env),userName:"Tbrain owner",
      userID:new Uint8Array(createHash("sha256").update(env.TBRAIN_OWNER).digest()),
      authenticatorSelection:{residentKey:"required",userVerification:"required",authenticatorAttachment:"platform"}});
    await issue(db,req,"enroll",env,options.challenge);
    return interactivePage("<h1>Tbrain approval</h1><p>Create a passkey with Touch ID or your device lock. Keep the fingerprint shown after setup.</p>", "Create passkey",options,true);
  }
  try {
    const {challenge,response}=await req.json();
    if (typeof challenge!=="string" || !await consume(db,req,"enroll",env,challenge)) throw Error();
    const result=await verifyRegistrationResponse({response,expectedChallenge:challenge,
      expectedOrigin:env.TBRAIN_ORIGIN,expectedRPID:rp(env),requireUserVerification:true});
    if (!result.verified || !result.registrationInfo.userVerified) throw Error();
    const {id,publicKey,counter}=result.registrationInfo.credential;
    await db.query("insert into tbrain_access.passkeys(id,public_key,counter) values($1,$2,$3)",[id,Buffer.from(publicKey),counter]);
    return new Response("Pending verification. Confirm this public fingerprint in your setup chat: "+hash(publicKey).slice(0,16),{headers});
  } catch { return error("Enrollment failed. Reload to try again."); }
}

export function interactivePage(content,label,options,register=false,body="",type="application/x-www-form-urlencoded") {
  const nonce=randomBytes(18).toString("base64");
  const data=JSON.stringify({options,register,body,type}).replaceAll("<","\\u003c");
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>Tbrain owner verification</title><main style="max-width:42rem;margin:3rem auto;font:18px/1.5 system-ui;overflow-wrap:anywhere">
    ${content}<button style="padding:1rem">${label}</button><p role="status"></p></main>
    <script nonce="${nonce}">
    const {options,register,body,type}=${data};
    const button=document.querySelector('button');
    button.onclick=async()=>{
      button.disabled=true;
      const status=document.querySelector('[role=status]');
      try {
        const key=register
          ? await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)})
          : await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)});
        const proof=JSON.stringify({challenge:options.challenge,response:key.toJSON()});
        const res=await fetch(location.href,{method:'POST',body:register?proof:body,
          headers:register?{'Content-Type':'application/json'}:{'Content-Type':type,'X-Tbrain-Passkey':proof}});
        const callback=res.headers.get("X-Tbrain-OAuth-Return");
        if(res.status===204 && callback){location.assign(callback);return}
        if(res.redirected){location.assign(res.url);return}
        const text=await res.text();
        status.textContent=res.headers.get('content-type')?.includes('text/html')
          ? new DOMParser().parseFromString(text,'text/html').body.textContent : text;
      } catch {status.textContent='Verification interrupted. Reload and check the receipt before retrying.';button.disabled=false}
    };
    </script>`,{headers:{...headers,"Content-Type":"text/html; charset=utf-8",
      "Content-Security-Policy":`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`}});
}

export async function formGate(req,db,action,body,description) {
  const gate=await requirePasskey(req,db,action);
  if (gate?.status!==428) return gate;
  const {options,error:message}=await gate.json();
  if (!options) return error(message,428);
  return interactivePage("<h1>Confirm access</h1><pre>"+description.replaceAll("&","&amp;").replaceAll("<","&lt;")+"</pre>",
    "Verify with passkey",options,false,body);
}
