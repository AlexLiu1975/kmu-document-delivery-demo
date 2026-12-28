'use strict';
const fs=require('node:fs');
const vm=require('node:vm');
const test=require('node:test');
const assert=require('node:assert/strict');
function adapter(ipFails=false, staffAllowed=true, authDelay=0){
 const writes=[], confidentialWrites=[],auth={currentUser:null};
 const storage=new Map();
 const window={FirebaseStoreCore:require('../firebase-store-core'),UsageCore:require('../usage-core'),DocumentStatus:require('../status'),dispatchEvent:()=>{}};
 const context={window,crypto:require('node:crypto').webcrypto,URL,AbortController,setTimeout,clearTimeout,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options?.detail;}},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},initializeApp:()=>({}),initializeAuth:()=>auth,browserLocalPersistence:{},signInWithEmailAndPassword:async(a,email,password)=>{if(password!=='fixture-password-123')throw Error('invalid');auth.currentUser={uid:'staff-a',isAnonymous:false};},getDoc:async ref=>ref.path.startsWith('staffAdmins/')
   ? {exists:()=>staffAllowed&&!auth.currentUser?.isAnonymous,data:()=>({enabled:true,employeeNumber:'1115034'})}
   : {exists:()=>ref.path.endsWith('1151100099'),data:()=>({documentNumber:'1151100099',year:'115',typeCode:'11',serial:'00099',status:'R',assignee:'1115034'})},updatePassword:async(user,password)=>{assert.equal(user,auth.currentUser);assert.equal(user.uid,'staff-a');assert.equal(typeof password,'string');},signInAnonymously:async()=>{if(authDelay)await new Promise(r=>setTimeout(r,authDelay));auth.currentUser={uid:'uid-a',isAnonymous:true};},signOut:async()=>{auth.currentUser=null;},getFirestore:()=>({}),firebaseConfig:{},collection:()=>({}),doc:(db,...parts)=>({path:parts.join('/')}),serverTimestamp:()=> 'TIME',addDoc:async(ref,record)=>writes.push(record),setDoc:async(ref,record)=>confidentialWrites.push({path:ref.path,record}),runTransaction:async(db,callback)=>{await callback({get:async()=>({exists:()=>false}),set:()=>{}});},fetch:async()=>{if(ipFails)throw Error('offline');return {ok:true,json:async()=>({ip:'203.0.113.7'})};}};
 const source=fs.readFileSync(require.resolve('../firebase-store.js'),'utf8').replace(/^import[\s\S]*?;\s*/gm,'');
 vm.runInNewContext(source,context,{filename:'firebase-store.js'});
 return {store:window.firebaseDocumentStore,writes,confidentialWrites};
}
async function settle(){for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));}
test('browser adapter records visit, login, query, successful receive and rejected archive',async()=>{
 const {store,writes}=adapter();await settle();
 await store.login('1234567');await settle();
 await store.recordUsage('QUERY','1151103143','not_found');
 await store.receive('1151103143','1234567');await settle();
 await assert.rejects(()=>store.archive('1151103143','1234567'));await settle();
 assert.deepEqual(writes.map(r=>r.action),['PAGE_VIEW','LOGIN','QUERY','RECEIVE','ARCHIVE']);
 assert.equal(writes[3].ip,'203.0.113.7');assert.equal(writes[3].documentNumber,'1151103143');assert.equal(writes[3].employeeNumber,'1234567');assert.equal(writes[4].result,'failure');
});
test('unavailable IP does not prevent login or successful document mutation',async()=>{
 const {store,writes}=adapter(true);await settle();await store.login('1234567');await settle();await store.receive('1151103143','1234567');await settle();
 assert.equal(writes.find(r=>r.action==='RECEIVE').ipStatus,'unavailable');assert.equal(writes.find(r=>r.action==='RECEIVE').result,'success');
});

test('staff password login validates UID authorization and can restore session',async()=>{
 const {store}=adapter();await settle();await assert.rejects(()=>store.login('1115034'),/密碼/);await assert.rejects(()=>store.login('1115034','wrong'),/錯誤/);await store.login('1115034','fixture-password-123');assert.equal((await store.staffSession()).employeeNumber,'1115034');await assert.rejects(()=>store.changePassword('1234567'),/8/);await store.changePassword('Abcd1234');await store.logout();assert.equal(await store.staffSession(),null);
});
test('password login cannot grant access without protected staff UID authorization',async()=>{
 const {store}=adapter(false,false);await settle();await assert.rejects(()=>store.login('1115034','fixture-password-123'),/尚未啟用/);assert.equal(await store.staffSession(),null);
});

test('immediate staff login waits for initial anonymous sign-in before password sign-in',async()=>{const {store}=adapter(false,true,30);await store.login('1115034','fixture-password-123');await new Promise(r=>setTimeout(r,60));assert.equal((await store.staffSession()).employeeNumber,'1115034');});

test('general employee reads only one exact document through queryDocument',async()=>{const {store}=adapter();await settle();await store.login('1234567');const found=await store.queryDocument('1151100099');assert.equal(found.documentNumber,'1151100099');assert.equal(await store.queryDocument('1151100098'),null);await assert.rejects(()=>store.queryDocument('bad-number'));});

 test('confidential updates require authorized staff and use a separate collection',async()=>{
  const {store,confidentialWrites}=adapter();await settle();
  await store.login('1234567');
  await assert.rejects(()=>store.setConfidential('1151103806','1234567',true));
  assert.equal(confidentialWrites.length,0);
  await store.login('1115034','fixture-password-123');
  await store.setConfidential('1151103806','1115034',true);
  await store.setConfidential('1150003806','1115034',true);
  await store.setConfidential('1151103806','1115034',false);
  assert.deepEqual(confidentialWrites.map(w=>w.path),['confidentialDocuments/1151103806','confidentialDocuments/1150003806','confidentialDocuments/1151103806']);
  assert.deepEqual(confidentialWrites.map(w=>w.record.confidential),[true,true,false]);
  await assert.rejects(()=>store.setConfidential('1151103806','1115034','true'));
  await store.logout();
  await assert.rejects(()=>store.setConfidential('1151103806','1115034',true));
  assert.equal(confidentialWrites.length,3);
});
