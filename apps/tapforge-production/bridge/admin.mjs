import {env} from 'cloudflare:workers'
import {database} from '../server/db.mjs'
export {verifyIdToken} from '../server/auth.mjs'
import {subject} from '../server/auth.mjs'
export const adminAuth={verifyIdToken:subject}
export const adminDb=database({fetch:req=>env.FIRESTORE.fetch(req)})
