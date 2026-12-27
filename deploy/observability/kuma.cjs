// Run via docker compose exec -T kuma node -e ... with the admin password on stdin.
const { io } = require('socket.io-client');
const password = require('fs').readFileSync(0,'utf8').trim();
if (password.length < 24) throw new Error('Provide the existing long password');
const socket = io('http://127.0.0.1:3001', { transports: ['websocket'], reconnection: false });
const monitors = {
  api:'TripPocket · API', https:'TripPocket · HTTPS', postgres:'PostgreSQL',
  ubuntu:'Ubuntu и Docker', backup:'Резервная копия VM',
};
if (process.argv.includes('--pilot')) {
  monitors.pilot = 'Пилот · API, PostgreSQL и Caddy';
  monitors['pilot-backup'] = 'Пилот · копия в Яндексе и расписание';
}
let seen;
socket.on('monitorList', list => { seen = Object.values(list); });
const rpc = (name, ...args) => new Promise((resolve,reject) => {
  socket.timeout(10000).emit(name, ...args, (err, res) => {
    if (err || !res?.ok) return reject(new Error(name + ' failed: ' + (res?.msg || 'timeout')));
    resolve(res);
  });
});
const timer = setTimeout(()=>process.exit(2),45000);
socket.once('info', async () => {
  try {
    if (process.argv.includes('--setup')) await rpc('setup','admin',password);
    await rpc('login',{username:'admin',password});
    await rpc('getMonitorList');
    if (!seen) throw new Error('No monitor list');
    for (const [key,name] of Object.entries(monitors)) {
      const url='http://samples:9100/'+key;
      if (seen.some(m=>m.url===url)) continue;
      await rpc('add',{type:'http',name,url,method:'GET',interval:60,retryInterval:60,
        maxretries:1,timeout:8,accepted_statuscodes:['200-299'],notificationIDList:{},
        conditions:[],ignoreTls:false,upsideDown:false,maxredirects:0,active:true});
      console.log('Configured',key);
    }
    await rpc('getMonitorList');
    const count=Object.keys(monitors).filter(k=>seen.some(m=>m.active && m.url==='http://samples:9100/'+k)).length;
    console.log('Monitors:',count);
    if (count!==Object.keys(monitors).length) process.exitCode=1;
  } catch(e) {
    console.error(e.message.slice(0,120));
    process.exitCode=1;
  } finally {clearTimeout(timer);socket.close();}
});
