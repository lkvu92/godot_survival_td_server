// Private, best-effort counters. No application credentials, tokens or request URLs.
const {createClient} = require('@redis/client');
const {createSocket} = require('node:dgram');
const {isIP} = require('node:net');
const db = createClient({url:'redis://meter-cache:6379', disableOfflineQueue:true});
db.on('error', () => {});
const ttl = 120;

async function main() {
  await db.connect();
  if (process.argv[2] === 'recent') {
    const ids = await db.lRange('recent-ids', 0, 99);
    const rows = ids.length ? await db.mGet(ids.reverse()) : [];
    for (const raw of rows) if (raw) console.log(raw);
    await db.quit();
    return;
  }
  const socket = createSocket('udp4');
  socket.on('message', async (bytes, peer) => {
    if (peer.address !== process.env.NGINX_IP || !db.isReady || bytes.length > 2048) return;
    try {
      const text = bytes.toString();
      const {ip, utc, route, status, rate, conn, id} = JSON.parse(text.slice(text.indexOf('{')));
      if (!isIP(ip) || !/^[a-z]+$/.test(route) || !/^[0-9a-f]{32}$/.test(id)) return;
      const key = ['ip',ip,route,Math.floor(Date.now()/60000)].join(':');
      const raw = JSON.stringify({utc,ip,route,status,rate,conn,id});
      await db.multi().incr(key).expire(key,ttl)
        .set('event:'+id,raw,{EX:ttl}).lPush('recent-ids','event:'+id)
        .lTrim('recent-ids',0,99).expire('recent-ids',ttl).exec();
    } catch { /* Never emit unparsed datagrams or hold up requests. */ }
  });
  socket.bind(5514,'0.0.0.0');
}
main().catch(() => { process.exitCode=1; });
