// Small, optional occurrence summary; it contains neither text nor fingerprints.
export function createSampleStatusIndex(data) {
  if (!data || data.version!==1 || data.format!=='shallowmod-sample-status' || !Array.isArray(data.songs))
    throw new Error('The sample occurrence index has an unsupported format.');
  const byPath=new Map();
  for(const row of data.songs) {
    if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[0].startsWith('Protracker/')||
       byPath.has(row[0])||!Array.isArray(row[1])||row[1].length>93||row[1].length%3)
      throw new Error('The sample occurrence index has invalid song data.');
    const numbers=new Set();
    for(let i=0;i<row[1].length;i+=3) {
      const [number,length,shared]=row[1].slice(i,i+3);
      if(!Number.isSafeInteger(number)||number<0||number>=31||numbers.has(number)||
         !Number.isSafeInteger(length)||length<2||length>131070||length%2||![0,1].includes(shared))
        throw new Error('The sample occurrence index has invalid sample data.');
      numbers.add(number);
    }
    // Keep compact arrays for every song and expand only the song being viewed.
    byPath.set(row[0],row[1]);
  }
  return {get(path){
    const values=byPath.get(path);if(!values)return null;
    const slots=[];for(let i=0;i<values.length;i+=3)slots.push({number:values[i],length:values[i+1],shared:values[i+2]===1});
    return slots;
  }};
}

if(typeof WorkerGlobalScope!=='undefined' && self instanceof WorkerGlobalScope) {
  let pending=null;
  function load() {
    if(!pending)pending=fetch(new URL('../data/sample-status.json',import.meta.url),{cache:'no-cache'}).then(response=>{
      if(!response.ok)throw new Error(response.status===404?'Sample occurrence indicators are not available in this build.':`Sample occurrence download failed (HTTP ${response.status}).`);
      return response.json();
    }).then(createSampleStatusIndex).catch(error=>{pending=null;throw error;});
    return pending;
  }
  self.addEventListener('message',({data})=>{
    const {id,path}=data||{};
    if(!Number.isSafeInteger(id)||typeof path!=='string')return;
    load().then(index=>self.postMessage({id,path,result:index.get(path)}))
      .catch(error=>self.postMessage({id,path,error:error?.message||'Could not load sample occurrences.'}));
  });
}
