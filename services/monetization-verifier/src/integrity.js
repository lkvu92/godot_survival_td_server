import {createHash} from "node:crypto";

export function orderHash({account,server,generation,product,nonce}) {
  return createHash("sha256").update(JSON.stringify([
    "create_purchase_order",account,server,String(generation),product,"android",nonce
  ])).digest("hex");
}

export function evaluate(payload,order,config,now=Date.now(),expectedHash=orderHash(order)) {
  const request=payload?.requestDetails, app=payload?.appIntegrity;
  if(!request || request.requestPackageName!==config.packageName || request.requestHash!==expectedHash)
    return "binding";
  const timestamp=Number(request.timestampMillis);
  if(!Number.isSafeInteger(timestamp)||now-timestamp>120000||timestamp-now>10000)return "stale";
  if(app?.appRecognitionVerdict!=="PLAY_RECOGNIZED"||app.packageName!==config.packageName)return "app";
  if(!Array.isArray(app.certificateSha256Digest)||!app.certificateSha256Digest.some(d=>
    typeof d==="string" && config.certs.some(cert=>cert.replace(/=$/,"")===d.replace(/=$/,""))))
    return "signer";
  if(payload.accountDetails?.appLicensingVerdict!=="LICENSED")return "license";
  const devices=payload.deviceIntegrity?.deviceRecognitionVerdict;
  if(!Array.isArray(devices)||!devices.includes("MEETS_DEVICE_INTEGRITY"))return "device";
  return "pass";
}

export function integrityVerifier(env,decode) {
  const mode=env.C309_INTEGRITY_MODE||"off";
  if(mode==="off")return null;
  const config={packageName:env.GOOGLE_PLAY_PACKAGE_NAME,
    certs:(env.C309_PLAY_CERTIFICATES||"").split(",").map(s=>s.trim())};
  if(!["observe","enforce"].includes(mode)||env.APP_ENVIRONMENT!=="production"||
     !/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+$/.test(config.packageName||"")||
     !config.certs.every(v=>/^[a-zA-Z0-9_-]{43}=?$/.test(v)))throw Error("Invalid Play integrity configuration");
  let active=0;
  return async order=>{
    if(!order||typeof order.token!=="string"||!order.token||order.token.length>32768||
       !/^[a-f0-9]{32}$/.test(order.nonce)||typeof order.account!=="string"||!order.account||
       typeof order.server!=="string"||!Number.isSafeInteger(order.generation)||order.generation<0||
       typeof order.product!=="string"||!order.product)return "invalid";
    if(active>=8)return "unavailable";
    active++;
    try{
      const decoded=await decode(config.packageName,order.token);
      return evaluate(decoded,order,config);
    }catch{return "unavailable";}
    finally{active--;}
  };
}

// Only the authenticated Nakama service supplies the pending login's challenge.
export function buildVerifier(env,decode,versions) {
  const config={packageName:env.GOOGLE_PLAY_PACKAGE_NAME,
    certs:(env.C309_PLAY_CERTIFICATES||"").split(",").map(s=>s.trim())};
  let active=0;
  return async ({digest,token})=>{
    if(env.APP_ENVIRONMENT!=="production" || config.packageName!=="vn.lkvu92.survivaltd" ||
       !config.certs.every(v=>/^[a-zA-Z0-9_-]{43}=?$/.test(v)) || active>=8)
      return {decision:"unavailable"};
    if(typeof digest!=="string" || !/^[a-f0-9]{64}$/.test(digest) ||
       typeof token!=="string" || !token || token.length>32768) return {decision:"invalid"};
    active++;
    try {
      const payload=await decode(config.packageName,token);
      const decision=evaluate(payload,null,config,Date.now(),digest);
      if(decision!=="pass")return {decision};
      const code=String(payload.appIntegrity.versionCode);
      const version=versions[code];
      if(!/^[1-9][0-9]*$/.test(code) || !/^\d+\.\d+\.\d+$/.test(version))return {decision:"unknown_build"};
      return {decision,version};
    } catch {return {decision:"unavailable"};}
    finally {active--;}
  };
}
