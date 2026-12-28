// Draft editor adapted from ShallowSID. Done and dismissal save; Cancel discards.
import { MAX_TAGS } from './tags-core.js';
import { curatedTagEdit, effectiveTagIds } from './tags.js';
import { esc, toast } from './ui.js';

function ago(time) {
  if(!time)return '';
  const days=Math.floor((Date.now()-time)/86400000);
  return days<1?'today':days===1?'yesterday':days<30?`${days} days ago`:new Date(time).toLocaleDateString();
}

export class TagSheet {
  constructor(tags) {
    this.tags=tags; this.modal=document.getElementById('tag-modal'); this.root=document.getElementById('tag-sheet');
    document.getElementById('tag-cancel').addEventListener('click',()=>{this.cancelled=true;this.modal.dismiss();});
    document.getElementById('tag-done').addEventListener('click',()=>this.modal.dismiss());
    this.modal.addEventListener('didDismiss',()=>this.finish());
    this.root.addEventListener('click',e=>{const chip=e.target.closest('[data-toggle-tag]');if(chip)this.toggle(chip.dataset.toggleTag);});
    this.root.addEventListener('keydown',e=>{const chip=e.target.closest('[data-toggle-tag]');if(chip&&(e.key==='Enter'||e.key===' ')){e.preventDefault();chip.click();}});
    this.root.addEventListener('ionInput',e=>{if(e.target.id==='tag-filter'){this.filter=String(e.detail.value??'').trim().toLowerCase();this.renderChips();}});
  }
  async open(item) {
    if(!this.tags.canTag||!item||this.item)return;
    if(!this.tags.vocab.byId.size)return toast('Tags are unavailable. Reload and try again.',{color:'danger'});
    this.item=item;this.cancelled=false;this.filter='';this.draft=null;this.render();await this.modal.present();
    try {
      await this.tags.refresh(item);
      if(this.item!==item)return;
      const ids=effectiveTagIds(item,this.tags);
      this.savedEdit=JSON.stringify(this.tags.songEdit(item.path,0));
      this.saved=new Set(ids);this.draft=new Set(ids);
      this.invites=[];if(this.tags.isAdmin)try{this.invites=await this.tags.invites();}catch{}
      if(this.item===item)this.render();
    } catch(err) {
      if(this.item!==item)return;
      this.root.innerHTML=`<div class="empty"><p>Couldn't load tags: ${esc(err.message)}</p><ion-button id="tag-retry">Retry</ion-button></div>`;
      this.root.querySelector('#tag-retry').onclick=async()=>{this.item=null;await this.modal.dismiss();this.open(item);};
    }
  }
  toggle(id) {
    if(!this.draft)return;
    const focused=document.activeElement?.closest?.('[data-toggle-tag]')?.dataset.toggleTag===id;
    if(this.draft.has(id))this.draft.delete(id);
    else if(this.draft.size>=MAX_TAGS)return toast(`At most ${MAX_TAGS} tags per module`,{color:'warning'});
    else this.draft.add(id);
    this.renderChips();
    if(focused){
      const chip=this.root.querySelector(`[data-toggle-tag="${id}"]`);
      Promise.resolve(chip?.componentOnReady?.()).then(()=>requestAnimationFrame(()=>{
        if(chip?.isConnected&&document.activeElement===document.body)chip.focus({preventScroll:true});
      })).catch(()=>{});
    }
  }
  render() {
    this.root.innerHTML=`<div class="tag-sheet-head"><h2>${esc(this.item.title)}</h2><p>${esc(this.item.author)}</p></div>
      <ion-searchbar id="tag-filter" aria-label="Filter tags" placeholder="Filter tags" debounce="0" autocapitalize="off" spellcheck="false"></ion-searchbar>
      <div id="tag-chips">${this.draft?'':'<div class="empty"><ion-spinner></ion-spinner></div>'}</div>
      <p class="sound-note" id="tag-audit"></p>
      <p class="sound-note">Tags combine source categories with curator choices. Everyone else sees changes after the tag index is published.</p>`;
    if(this.draft) {
      this.renderChips();
      const edited=this.tags.tagsFor(this.item).edited?.whole;
      if(edited?.by){const who=this.tags.whoIs(edited.by,this.invites);if(who==='you'||this.tags.isAdmin)this.root.querySelector('#tag-audit').textContent=`Last edited by ${who??'a curator'}, ${ago(edited.at)}.`;}
    }
  }
  renderChips() {
    const box=this.root.querySelector('#tag-chips');if(!box||!this.draft)return;
    const groups=this.tags.vocab.groups.map(g=>[g,g.tags.filter(t=>!this.filter||t.label.toLowerCase().includes(this.filter)||t.id.includes(this.filter))]).filter(([,list])=>list.length);
    box.innerHTML=groups.length?groups.map(([g,list])=>`<h3 class="sound-section">${esc(g.name)}</h3><div class="chips tag-chips">${list.map(t=>{
      const on=this.draft.has(t.id);return `<ion-chip data-toggle-tag="${esc(t.id)}" class="tag-toggle${on?' is-on':''}" role="checkbox" tabindex="0" aria-checked="${on}" ${t.description?`title="${esc(t.description)}"`:''}>${on?'<ion-icon name="checkmark" aria-hidden="true"></ion-icon>':''}<ion-label>${esc(t.label)}</ion-label></ion-chip>`;
    }).join('')}</div>`).join(''):`<div class="empty"><p>No matching tags.</p></div>`;
  }
  async finish() {
    const item=this.item,draft=this.draft,saved=this.saved,savedEdit=this.savedEdit,cancelled=this.cancelled;this.item=null;this.draft=null;
    if(cancelled||!item||!draft||!saved||draft.size===saved.size&&[...draft].every(id=>saved.has(id)))return;
    try {
      await this.tags.refresh(item);
      const current=new Set(effectiveTagIds(item,this.tags));
      if(JSON.stringify(this.tags.songEdit(item.path,0))!==savedEdit||current.size!==saved.size||[...current].some(id=>!saved.has(id)))throw new Error('Tags changed while editing. Reopen the sheet and try again.');
      await this.tags.save(item.path,[{song:0,...curatedTagEdit(item,this.tags,saved,draft)}]);
    }
    catch(err){toast(`Couldn't save: ${err.message}`,{color:'danger'});}
  }
}
