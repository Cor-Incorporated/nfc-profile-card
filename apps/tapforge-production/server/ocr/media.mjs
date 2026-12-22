export const avatarLimit = 5 * 1024 * 1024;
export const avatarTypes = Object.freeze({
  'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'
});
export function mediaType(value) {
  if (typeof value !== 'string') return '';
  const type=value.toLowerCase();
  return type==='image/jpg'?'image/jpeg':type;
}
export function scanLimit(type) {
  if (Object.hasOwn(avatarTypes, mediaType(type))) return 4*1024*1024;
  return ['image/heic','image/heif'].includes(mediaType(type)) ? 8*1024*1024 : 0;
}
export function isImage(bytes, type) {
  if (!(bytes instanceof Uint8Array)||bytes.length < 12) return false;
  const word=(i,len)=>String.fromCharCode(...bytes.subarray(i,i+len));
  switch(mediaType(type)) {
    case 'image/png': return [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v)&&word(12,4)==='IHDR';
    case 'image/jpeg': return bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
    case 'image/webp': return word(0,4)==='RIFF'&&word(8,4)==='WEBP';
    case 'image/gif': return /^GIF8[79]a$/.test(word(0,6));
    case 'image/heic':
    case 'image/heif': return word(4,4)==='ftyp'&&['mif1','msf1','heic','heix','hevc','hevx'].includes(word(8,4));
    default: return false;
  }
}
export function scanPayload(payload) {
  const image=payload?.image, mimeType=mediaType(payload?.mimeType);
  if (!mimeType||typeof image!=='string'||!image||image.length>scanLimit(mimeType)) return null;
  const prefix=/^data:(image\/[a-z]+);base64,/i.exec(image);
  if (prefix&&mediaType(prefix[1])!==mimeType) return null;
  const encoded = image.slice(prefix?.[0].length||0);
  if (!encoded.length || encoded.length%4!==0 || /[^A-Za-z0-9+/=]/.test(encoded) || encoded.slice(0,-2).includes('=')) return null;
  try {
    const head=Uint8Array.from(atob(encoded.slice(0,48)),c=>c.charCodeAt(0));
    atob(encoded.slice(-4));
    return isImage(head,mimeType)?{image:encoded,mimeType}:null;
  }catch{return null}
}
