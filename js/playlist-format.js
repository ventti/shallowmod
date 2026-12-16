import {archiveURL, isArchivePath} from './mod.js';

// Only accept Modland module paths, never fetch or store playlist contents remotely.
export function parsePlaylist(text, hasPath) {
  const paths=[], seen=new Set(); let skipped=0;
  for(const raw of text.split(/\r?\n/)) {
    const line=raw.trim(); if(!line||line.startsWith('#'))continue;
    let path=line.replace(/^\//,'');
    try {
      if(/^https?:/i.test(line)) {
        const url=new URL(line);
        if(url.origin!=='https://modland.com'||!url.pathname.startsWith('/pub/modules/')||url.search||url.hash){skipped++;continue;}
        path=url.pathname.slice('/pub/modules/'.length).split('/').map(decodeURIComponent).join('/');
      } else {
        if(path.startsWith('pub/modules/'))path=path.slice('pub/modules/'.length);
        if(!hasPath(path))path=path.split('/').map(decodeURIComponent).join('/');
      }
    } catch {skipped++;continue;}
    if(!isArchivePath(path)||!hasPath(path)){skipped++;continue;}
    if(!seen.has(path)){seen.add(path);paths.push(path);}
  }
  return {paths,skipped};
}
export function formatPlaylist(items) {
  return '#EXTM3U\n'+items.map(item=>`#EXTINF:-1,${item.title.replace(/[\r\n]/g,' ')}\n${archiveURL(item.path)}`).join('\n')+'\n';
}
