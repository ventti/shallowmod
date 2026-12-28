// Curation and admin controls adapted from ShallowSID's Curation tab.
import { TAG_GROUPS, definitionId, isCuratorId, isInviteSecret, tagCatalog } from './tags-core.js';
import { esc, toast, prompt, confirmDialog } from './ui.js';

export class CurationUI {
  constructor(tags, sync, {root, isCurrent, rerender, showEdits}) {
    Object.assign(this,{tags,sync,root,isCurrent,rerender,showEdits});this.seq=0;this.pendingInvite=null;
  }
  invite(secret) {this.pendingInvite=isInviteSecret(secret)?secret:'invalid';}
  async render() {
    const seq=++this.seq, stale=()=>seq!==this.seq||!this.isCurrent(), tags=this.tags;
    this.root.innerHTML='<div class="empty"><ion-spinner></ion-spinner></div>';
    let card='';
    if(this.pendingInvite) {
      try {
        const s=this.pendingInvite==='invalid'?{status:'invalid'}:await tags.checkInvite(this.pendingInvite);
        if(stale())return;
        const messages={invalid:'This invite link is incomplete.',missing:"This invite doesn't exist.",used:'This invite has already been used.',expired:'This invite has expired.',cancelled:'This invite was cancelled.'};
        const already=tags.role==='admin'||(tags.role&&s.role==='curator');
        const text=messages[s.status]||(already?"You're already a curator or admin.":`As ${s.role==='admin'?'an admin':'a curator'}, you can tag modules. Accepting also turns on encrypted Sync if needed.`);
        card=`<section class="composer-head"><h1 class="composer-name">Curator invite</h1><p class="composer-meta">${esc(text)}</p><div class="playlist-head">${s.status==='ok'&&!already?'<ion-button id="accept-curator">Accept Invite</ion-button>':''}<ion-button id="dismiss-curator" fill="clear">${s.status==='ok'&&!already?'Not Now':'OK'}</ion-button></div></section>`;
      } catch(e) {if(stale())return;card=`<div class="empty"><p>Couldn't check the invite: ${esc(e.message)}</p><ion-button id="retry-invite">Retry</ion-button><ion-button id="dismiss-curator" fill="clear">Cancel</ion-button></div>`;}
    }
    if(stale())return;
    this.root.innerHTML=card+(tags.cid?`<section class="composer-head"><div class="tag-avatar"><ion-icon name="${tags.isAdmin?'shield-checkmark':'pricetags'}"></ion-icon></div><h1 class="composer-name">${tags.role?(tags.isAdmin?"You're an admin":"You're a curator"):'Your curator rights are off'}</h1><p class="composer-meta">${tags.role?'Use Tag in Now Playing or Edit Tags in a module menu.': 'An admin can turn your curator rights back on.'}</p>${!this.sync.enabled&&tags.role?'<p class="composer-meta">Turn on Sync to curate from your other devices.</p>':''}<div class="playlist-head"><ion-button id="my-edits" fill="outline">Your Edits</ion-button><ion-button id="leave-curation" fill="clear" color="medium">Stop Curating Here</ion-button></div></section>`:'')+
      (tags.isAdmin?'<div class="playlist-head"><ion-button id="manage-tags">Manage Tags</ion-button></div><section id="tag-management" hidden></section><h2 class="section-title">Curators</h2><div class="playlist-head"><ion-button id="new-invite"><ion-icon slot="start" name="person-add-outline"></ion-icon>Invite a Curator</ion-button></div><ion-list id="curator-list"><div class="empty"><ion-spinner></ion-spinner></div></ion-list>':(!tags.cid&&!card?'<div class="empty"><p>Curators need an invite from an admin.</p></div>':''));
    const get=id=>this.root.querySelector('#'+id);
    get('retry-invite')?.addEventListener('click',()=>this.render());
    get('dismiss-curator')?.addEventListener('click',()=>{this.pendingInvite=null;this.rerender();});
    get('accept-curator')?.addEventListener('click',async e=>{e.target.disabled=true;try{await tags.claim(this.pendingInvite);this.pendingInvite=null;if(this.sync.configured&&!this.sync.enabled)await(this.sync.hasKey?this.sync.resume():this.sync.turnOn());if(this.sync.status==='error')toast(`Sync couldn't start: ${this.sync.error}`,{color:'warning',duration:8000});}catch(err){toast(`Couldn't join: ${err.message}`,{color:'danger'});}this.rerender();});
    get('my-edits')?.addEventListener('click',()=>this.showEdits(tags.cid));
    get('leave-curation')?.addEventListener('click',async()=>{if(await confirmDialog('Stop curating here?',"This device and devices syncing with it can't tag modules any more. You need a new invite to start again.",'Stop Curating')){tags.leave();this.rerender();}});
    get('manage-tags')?.addEventListener('click',()=>this.manageTags(stale));
    get('new-invite')?.addEventListener('click',()=>this.newInvite());
    if(tags.isAdmin)this.fillCurators(stale);
  }
  async newInvite() {
    const note=await prompt('Invite a Curator',{placeholder:"Who it's for (only you see this)",confirm:'Create Link'});if(note===null)return;
    try {
      const link=await this.tags.createInvite(note);
      if(navigator.share){try{await navigator.share({title:'ShallowMOD curator invite',text:'Tag modules on ShallowMOD. This link works once for two weeks.',url:link});}catch(e){if(e.name!=='AbortError')this.linkDialog(link);}}
      else this.linkDialog(link);
    }catch(err){toast(`Couldn't create an invite: ${err.message}`,{color:'danger'});}
    this.rerender();
  }
  linkDialog(link) {
    const alert=document.createElement('ion-alert');Object.assign(alert,{header:'Curator invite',message:'Share this one-time link securely.',inputs:[{name:'link',value:link,attributes:{readonly:true,'aria-label':'Curator invite link'}}],buttons:[{text:'Close',role:'cancel'},{text:'Copy',handler:()=>{navigator.clipboard?.writeText(link).catch(()=>{});}}]});document.body.append(alert);alert.addEventListener('didDismiss',()=>setTimeout(()=>alert.remove(),0));alert.present();
  }
  async fillCurators(stale) {
    const list=this.root.querySelector('#curator-list');let rows;
    try{rows=await this.tags.invites();}catch(err){if(!stale())list.innerHTML=`<div class="empty"><p>Couldn't load: ${esc(err.message)}</p><ion-button id="retry-curators">Retry</ion-button></div>`;list.querySelector('#retry-curators')?.addEventListener('click',()=>this.fillCurators(stale));return;}
    if(stale())return;
    list.innerHTML=rows.length?rows.map(row=>{const c=row.curator,waiting=!c&&!row.used&&!row.missing&&!row.cancelled&&row.exp>Date.now();const state=c?(c.active?'Curator':'Off'):row.cancelled?'Expired by an admin':row.missing?'Not found':waiting?`Waiting - expires ${new Date(row.exp).toLocaleDateString()}`:'Expired';return `<ion-item lines="full"><ion-icon slot="start" name="${c?'person-outline':'hourglass-outline'}"></ion-icon><ion-label><h3>${esc(row.note||'No name')}</h3><p>${esc(state)}</p></ion-label>${c?`<ion-button slot="end" fill="clear" size="small" data-edits="${esc(c.cid)}">Edits</ion-button>${c.role==='curator'?`<ion-toggle slot="end" data-active="${esc(c.cid)}" ${c.active?'checked':''} aria-label="Can tag ${esc(row.note||'curator')}"></ion-toggle>`:''}`:''}${waiting?`<ion-button slot="end" fill="clear" color="danger" data-expire="${esc(row.hash)}">Expire</ion-button>`:''}</ion-item>`;}).join(''):'<div class="empty"><p>No invites yet. Invites you make show here.</p></div>';
    list.onclick=async e=>{const edit=e.target.closest('[data-edits]');if(edit)return this.showEdits(edit.dataset.edits);const btn=e.target.closest('[data-expire]');if(!btn||!await confirmDialog('Expire invite?','This link stops working now. You can send a new one later.','Expire'))return;try{await this.tags.expireInvite(btn.dataset.expire);}catch(err){toast(`Couldn't expire the invite: ${err.message}`,{color:'danger'});}this.rerender();};
    list.onionChange=async e=>{const cid=e.target.dataset?.active;if(!cid)return;e.target.disabled=true;try{await this.tags.setActive(cid,e.detail.checked);}catch(err){toast(`Couldn't change curator: ${err.message}`,{color:'danger'});}this.rerender();};
    list.addEventListener('ionChange',list.onionChange,{once:true});
  }
  async manageTags(stale, refresh=true) {
    const panel=this.root.querySelector('#tag-management');if(!panel)return;panel.hidden=false;panel.innerHTML='<div class="empty"><ion-spinner></ion-spinner></div>';
    try {
      const definitions=await this.tags.definitions(refresh);if(stale())return;
      const rows=tagCatalog(this.tags.vocab,definitions),byId=new Map(rows.map(t=>[t.id,t]));
      panel.innerHTML=`<h2 class="section-title">Manage Tags</h2><ion-button id="refresh-definitions" fill="outline">Refresh</ion-button><form id="definition-form" class="composer-head tag-definition-form"><h3 id="definition-title">Add Tag</h3><label>Name <input name="label" required maxlength="80"></label><label>Tag ID <input name="id" readonly></label><fieldset><legend>Category</legend>${TAG_GROUPS.map((g,i)=>`<label class="category-choice"><input type="radio" name="group" value="${g}" ${i===0?'checked':''}> ${g}</label>`).join('')}</fieldset><label>Description <textarea name="description" maxlength="500" placeholder="Optional"></textarea></label><div><button type="submit">Add Tag</button> <button type="button" id="cancel-definition" hidden>Cancel</button></div><p id="definition-error" role="alert"></p></form><p class="composer-meta">${rows.length} tags, ${rows.filter(t=>t.pending).length} pending. Select a tag to edit it.</p>${TAG_GROUPS.map(group=>`<h3 class="sound-section">${esc(group)}</h3><div class="chips tag-chips">${rows.filter(t=>t.group===group).map(t=>`<ion-chip data-definition="${esc(t.id)}" role="button" tabindex="0" class="tag-toggle${t.pending?' is-pending':''}" title="${esc(t.description)}">${t.pending?'<ion-icon name="time-outline" aria-label="Pending"></ion-icon>':''}${esc(t.label)}</ion-chip>`).join('')}</div>`).join('')}`;
      const form=panel.querySelector('#definition-form'),label=form.elements.label,id=form.elements.id,description=form.elements.description;let editing=null;
      const setMode=t=>{editing=t?.id??null;panel.querySelector('#definition-title').textContent=t?'Edit Tag':'Add Tag';form.querySelector('[type=submit]').textContent=t?'Save Tag':'Add Tag';panel.querySelector('#cancel-definition').hidden=!t;panel.querySelector('#definition-error').textContent='';label.value=t?.label??'';id.value=t?.id??'';description.value=t?.description??'';form.querySelector(`input[name=group][value="${t?.group??TAG_GROUPS[0]}"]`).checked=true;};
      panel.querySelector('#refresh-definitions').onclick=()=>this.manageTags(stale,true);panel.querySelector('#cancel-definition').onclick=()=>setMode(null);label.oninput=()=>{if(!editing)id.value=definitionId(label.value);};
      panel.onclick=e=>{const el=e.target.closest('[data-definition]');if(el){setMode(byId.get(el.dataset.definition));form.scrollIntoView({block:'start'});label.focus();}};
      panel.onkeydown=e=>{const el=e.target.closest('[data-definition]');if(el&&(e.key==='Enter'||e.key===' ')){e.preventDefault();el.click();}};
      form.onsubmit=async e=>{e.preventDefault();const button=form.querySelector('[type=submit]');button.disabled=true;try{const group=form.querySelector('input[name=group]:checked').value;if(editing)await this.tags.editDefinition(editing,label.value,group,description.value);else await this.tags.addDefinition(label.value,group,description.value);if(!stale())await this.manageTags(stale,false);}catch(err){if(!stale())panel.querySelector('#definition-error').textContent=err.message;}finally{button.disabled=false;}};
    }catch(err){if(!stale()){panel.innerHTML=`<p role="alert">${esc(err.message)}</p><ion-button id="retry-definitions">Retry</ion-button>`;panel.querySelector('#retry-definitions').onclick=()=>this.manageTags(stale,true);}}
  }
  async edits(cid, onItems) {
    const seq=++this.seq,stale=()=>seq!==this.seq||!this.isCurrent();
    if(!isCuratorId(cid)||(cid!==this.tags.cid&&!this.tags.isAdmin)){this.root.innerHTML='<div class="empty"><p>Only admins can see others\' edits.</p></div>';return;}
    this.root.innerHTML='<div class="empty"><ion-spinner></ion-spinner></div>';
    try{const edits=await this.tags.editsBy(cid);if(!stale())onItems(edits);}catch(err){if(!stale())this.root.innerHTML=`<div class="empty"><p>Couldn't load edits: ${esc(err.message)}</p></div>`;}
  }
}
