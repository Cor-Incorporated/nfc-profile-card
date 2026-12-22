import {defineConfig} from 'vite'
import {cloudflare} from '@cloudflare/vite-plugin'
import {fileURLToPath} from 'node:url'
import {resolve,dirname} from 'node:path'
import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
const here=dirname(fileURLToPath(import.meta.url))
const root=[resolve(here,'../..'),resolve(here,'../../..')].find(x=>existsSync(resolve(x,'src/app/icon.png'))&&existsSync(resolve(x,'src/contexts/AuthContext.tsx')))
if(!root)throw Error('Run inside the original application repository')
const require=createRequire(resolve(root,'package.json'))
const base=require('tailwindcss/loadConfig')(resolve(root,'tailwind.config.ts'))
const abs=(p:string)=>resolve(here,p)
export default defineConfig({
  plugins:[cloudflare()],
  resolve:{alias:[
    {find:'@/lib/firebase-admin',replacement:abs('bridge/admin.mjs')},
    {find:'@/lib/admin',replacement:abs('bridge/permissions.mjs')},
    {find:'firebase-admin/firestore',replacement:abs('server/db.mjs')},
    {find:'next/server',replacement:abs('bridge/server.mjs')},
    {find:'vcards-js',replacement:require.resolve('vcards-js')},
    {find:/^@\/lib\/firebase$/,replacement:abs('firebase.ts')},
    {find:/^@\//,replacement:root+'/src/'},
    ...['link','image','navigation','dynamic','font/google'].map(name=>({find:'next/'+name,replacement:abs('bridge/'+name+'.tsx')})),
    {find:/^firebase\//,replacement:root+'/node_modules/firebase/'}
   ],dedupe:['react','react-dom']},
  css:{postcss:{plugins:[require('tailwindcss')({...base,content:base.content.map((f:string)=>resolve(root,f))}),require('autoprefixer')()]}},
  oxc:{jsx:{runtime:'automatic'}},
  build:{assetsDir:'_tapforge/static',sourcemap:false,chunkSizeWarningLimit:1450,rolldownOptions:{output:{minify:{compress:{dropConsole:true}}}}},
  server:{host:'127.0.0.1',strictPort:true},preview:{host:'127.0.0.1',strictPort:true},
  envDir:false,
})
