const names=['lastName','firstName','phoneticLastName','phoneticFirstName','company','department','title','email','website'];
const string = value => {
  if (typeof value !== 'string'||value.length>4096||value.includes('\0')) throw Error('invalid field');
  return value;
};
export function contactOf(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)) throw Error('invalid contact');
  const allowed=new Set([...names,'addresses','phoneNumbers']);
  if(Object.keys(input).some(k=>!allowed.has(k))) throw Error('unknown field');
  const result=Object.fromEntries(names.map(k=>[k,string(input[k]??'')]));
  const list=(key,fields)=>{
    const entries=input[key]??[];
    if(!Array.isArray(entries)||entries.length>32)throw Error('invalid list');
    return entries.map(e=>{
      if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).some(k=>!fields.includes(k)))throw Error('invalid entry');
      return Object.fromEntries(fields.map(k=>[k,string(e[k]??'')]));
    });
  };
  result.addresses=list('addresses',['label','postalCode','address']);
  result.phoneNumbers=list('phoneNumbers',['type','number']);
  if(result.phoneNumbers.some(p=>!['WORK','MOBILE','FAX','OTHER'].includes(p.type)))throw Error('invalid phone');
  if(JSON.stringify(result).length>65536)throw Error('too large');
  return result;
}
