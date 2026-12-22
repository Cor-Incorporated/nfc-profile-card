import {createRoot} from 'react-dom/client'
import {lazy,Suspense} from 'react'
import {AuthProvider} from '@/contexts/AuthContext'
import {LanguageProvider} from '@/contexts/LanguageContext'
const pages={
 '/':lazy(()=>import('@/app/page')),
 '/signin':lazy(()=>import('@/app/signin/page')),
 '/dashboard':lazy(()=>import('@/app/dashboard/page')),
 '/dashboard/edit':lazy(()=>import('@/app/dashboard/edit/page')),
 '/dashboard/edit/design':lazy(()=>import('@/app/dashboard/edit/design/page')),
 '/dashboard/business-cards/scan':lazy(()=>import('./ScanPage')),
 '/dashboard/admin':lazy(()=>import('@/app/dashboard/admin/page'))
}
const Page=location.pathname.startsWith('/p/')?lazy(()=>import('./PublicPage')):pages[location.pathname as keyof typeof pages]
if(!Page)throw Error('unsupported path')
createRoot(document.getElementById('root')!).render(<AuthProvider><LanguageProvider>
<Suspense fallback={<div id="opening" role="status">TapForge</div>}><Page/></Suspense>
</LanguageProvider></AuthProvider>)
