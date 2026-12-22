import { initializeApp } from 'firebase/app'
import '@/app/globals.css'
async function start(){
 const res=await fetch('/_tapforge/firebase.json',{redirect:'error',cache:'no-store',credentials:'omit'})
 if(!res.ok)throw Error('config')
 const config=await res.json()
 if(config.projectId!=='nfc-profile-card'||config.storageBucket!=='nfc-profile-card.firebasestorage.app'||
  config.authDomain!=='nfc-profile-card.firebaseapp.com'||!config.appId?.startsWith('1:'+config.messagingSenderId+':web:')||!config.apiKey)throw Error('project')
 initializeApp(config)
 await import('./pages')
}
start().catch(()=>{
 if(document.getElementById('published-profile'))return
 const status=document.getElementById('opening')
 if(status){status.textContent='読み込めませんでした。';const retry=document.createElement('button');retry.textContent='再読み込み';retry.onclick=()=>location.reload();status.append(retry)}
})
