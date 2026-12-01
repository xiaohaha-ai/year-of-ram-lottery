'use strict';
const app = document.querySelector('#app');
const overlay = document.querySelector('#overlay');
const notice = document.querySelector('#notice');
const picture = name => `/assets/png/${name}.png`;
const art = ['gift-box','voucher','tea-bowl','ram-mug','porcelain-ram','scented-candle'];
const labels = {AWARDED:'已中奖',EXPIRED:'已逾期',UNUSED:'待使用',USED:'已使用',ADDRESS_REQUIRED:'待填写地址',PENDING:'待发货',SHIPPED:'已发货'};
const tabs = {prizes:'我的奖品',history:'抽奖记录'};
const state = {chances:0, records:[], tab:'prizes', drawing:false, angle:0, routeVersion:0};
let lastFocus, timer;
const focusable='button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href]';
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const image = (name, cls='', alt='', lazy=false) => `<img src="${picture(name)}" class="${cls}" alt="${escape(alt)}" draggable="false"${lazy?' loading="lazy"':''}>`;
function toast(text) {
  notice.textContent=text;clearTimeout(timer);timer=setTimeout(()=>notice.textContent='',2800);
}
async function api(path,body) {
  const options=body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {};
  const response=await fetch('/api/v1/'+path,{...options,cache:'no-store'});
  const result=await response.json();
  if(!response.ok || result.code!==0) throw Error(result.message || '请求失败，请重试');
  return result.data;
}
function go(path) {
  if(state.mode==='wechat' && location.pathname!==path){location.assign(path);return;}
  if(location.pathname!==path) history.pushState(null,'',path);
  scrollTo(0,0);renderRoute();
}
function placed(x,y,w,h) {
  return `left:${(x-9)/331*100}%;top:${(y-30)/594*100}%;width:${w/331*100}%;height:${h/594*100}%`;
}
function piece(name,pos,cls='') {
  return `<img class="piece ${cls}" style="${placed(...pos)}" src="${picture(name)}" alt="" draggable="false">`;
}
function statusText() {
  if (state.status==='ENDED') return '活动已结束';
  if (state.status==='UPCOMING') {
    const seconds=Math.max(0, Math.ceil((state.start*1000-Date.now())/1000));
    if (seconds>=86400) return `距开始 ${Math.ceil(seconds/86400)} 天`;
    return '距开始 '+[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(x=>String(x).padStart(2,'0')).join(':');
  }
  return '';
}
const wheelSlots = [
  ['gift','新春礼盒',50,24,23], ['voucher','新春礼券',81,39,22],
  ['tea','青瓷茶具',81,72,21], ['mug','羊年杯',50,90,21],
  ['ram','羊年摆件',20,72,19], ['candle','香薰蜡烛',21,39,17]
];
function wheelMarkup() {
  const slots=wheelSlots.map(([icon,name,x,y,width],i)=>`<div class="wheel-slot slot-${i}" style="left:${x}%;top:${y}%"><img src="/assets/wheel/${icon}.png" alt="" style="width:${width/32*100}%"><span>${name}</span></div>`).join('');
  return `<img class="piece" style="${placed(15,151,326,334)}" src="/assets/wheel/rim.v1.webp" fetchpriority="high" alt=""><div class="piece wheel" style="${placed(32,170,295,295)}">${slots}</div><img class="piece" style="${placed(164,148,30,27)}" src="/assets/wheel/pointer.png" alt="">`;
}
function home(pending=false) {
  if (!app.querySelector('.home')) {
    app.innerHTML=`<section class="home" aria-label="羊年到 · 新春抽奖"><h1 class="sr-only">羊年到 · 新春幸运抽奖</h1><div class="stage">
      ${piece('porcelain-ram',[12,45,116,139])}${piece('year-title',[133,77,154,72])}
      <button class="piece rules-link" data-act="rules" style="${placed(238,34,89,39)}">活动规则 ›</button>
      ${wheelMarkup()}
      <button class="piece" data-act="draw" disabled aria-label="立即抽奖" style="${placed(127,269,104,103)}"><span class="draw-text">立即<br>抽奖</span></button>
      <div class="piece chance" style="${placed(89,502,176,46)}"></div>
      <button class="piece" data-act="center" aria-label="我的奖品" style="${placed(89,565,176,51)}"><span class="gift-symbol" aria-hidden="true"></span>我的奖品</button>
      </div><div class="tail"></div></section>`;
    app.querySelector('.wheel').style.transform=`rotate(${state.angle}deg)`;
  }
  app.querySelector('[data-act="draw"]').disabled=pending || state.status!=='ACTIVE';
  app.querySelector('.chance').innerHTML=pending ? '读取抽奖机会…' : statusText() || `剩余 <em>${state.chances}</em> 次`;
}
function shell(title,content) {
  app.innerHTML=`<section class="sheet"><header><button class="back" aria-label="返回" data-act="back"></button><h1>${title}</h1>${image('cloud')}</header><div class="content">${content}</div></section>`;
}
function prizeCard(r,index) {
  const action={ADDRESS_REQUIRED:'填写地址',PENDING:'修改地址',SHIPPED:'查看物流'}[r.shipping_status] || (r.state==='UNUSED'?'去使用':'');
  return `<article class="card prize">${image(art[r.slot],'prize-art',r.prize_name,index>1)}<div class="prize-info"><h3>${escape(r.prize_name)}</h3>
  ${r.state==='UNUSED'?'':`<span class="badge">${labels[r.shipping_status || r.state]||'处理中'}</span>`}
  ${action?`<button class="gold" data-act="record" data-id="${escape(r.record_id)}">${action}</button>`:''}</div></article>`;
}
function wechatStart(scope) {
  const query=new URLSearchParams({scope,next:location.pathname});
  location.replace('/auth/wechat/start?'+query);
}
function requestProfile() {
  dialog(`<h2 id="dialog-title">微信授权</h2><p>使用微信昵称和头像识别你的活动账号，并在查看中心展示。</p><button class="gold modal-action" data-act="wx-profile">去微信授权</button>`,'small-dialog');
}
function profileRow() {
  if(state.mode!=='wechat')return '';
  const p=state.profile;
  if(!p?.authorized)return '<div class="wx-profile"><button data-act="wx-info">授权微信头像和昵称</button></div>';
  return `<div class="wx-profile">${p.avatar?`<img src="${escape(p.avatar)}" alt="微信头像" referrerpolicy="no-referrer">`:''}<b>${escape(p.nickname||'微信用户')}</b></div>`;
}
function center() {
  const nav=Object.entries(tabs).map(([key,title])=>`<button class="tab ${state.tab===key?'on':''}" aria-pressed="${state.tab===key}" data-act="tab" data-tab="${key}">${title}</button>`).join('');
  let list;
  if(state.tab==='prizes') list=state.records.map(prizeCard).join('');
  else if(state.tab==='history') list=state.records.map(r=>`<article class="history card"><div><b>${escape(r.prize_name)}</b><br><small>${escape(r.created_at.slice(0,16).replace('T',' '))}</small></div><span>${labels[r.shipping_status || r.state]||''}</span></article>`).join('');
  shell('查看中心',`${profileRow()}<nav class="tabs" aria-label="记录分类">${nav}</nav><div>${list||`<div class="card empty">暂无相关记录</div>`}</div>`);
}
function closeModal() {
  if(!overlay.childElementCount)return;
  overlay.replaceChildren();app.inert=false;document.body.classList.remove('modal-open');lastFocus?.focus({preventScroll:true});
}
function dialog(content,cls='') {
  lastFocus=document.activeElement;app.inert=true;document.body.classList.add('modal-open');
  overlay.innerHTML=`<div class="scrim"><div class="dialog-group"><section class="dialog ${cls}" role="dialog" aria-modal="true" aria-labelledby="dialog-title">${content}</section><button class="close" data-act="close" aria-label="关闭"><span>×</span></button></div></div>`;
  overlay.querySelector(focusable)?.focus({preventScroll:true});
}
function updateSdkStatus() {
  const label = document.getElementById('wechat-sdk-state');
  if (!label) return;
  const status = document.documentElement.dataset.wechatSdk;
  label.textContent = {pending:'连接中…', ready:'已连接', failed:'连接失败，请刷新重试'}[status] || '';
}
document.addEventListener('wechat-sdk-status', updateSdkStatus);
function rules() {
  const sdk = document.documentElement.dataset.wechatSdk
    ? '<div><span class="rule-label">微信接口</span><p id="wechat-sdk-state" role="status"></p></div>' : '';
  dialog(`<h2 id="dialog-title">活动规则</h2><div class="rulebody"><div><span class="rule-label">参与方式</span><p>每天可抽 1 次，次日零点更新。</p></div><div><span class="rule-label">奖品说明</span><p>奖品以实际抽奖结果为准。</p></div><div><span class="rule-label">中奖记录</span><p>可在「我的奖品」查看中奖结果。</p></div>${sdk}</div><button class="gold modal-action" data-act="close">我知道了</button>`,'rules');
  updateSdkStatus();
}
function result(r) {
  dialog(`<h2 id="dialog-title">恭喜中奖</h2>${image(art[r.slot],'hero-prize',r.prize_name)}${r.slot===0?image('result-caption','caption',r.prize_name):`<h3 class="result-name">${escape(r.prize_name)}</h3>`}<button class="gold modal-action" data-act="${r.slot===1?'record':'center'}" data-id="${escape(r.record_id)}">${r.slot===1?'查看礼券':'查看我的奖品'}</button>`);
}
function showRecord(id) {
  const r=state.records.find(r=>r.record_id===id);if(!r)return;
  closeModal();
  if(r.slot===1){
    const codeLabel=state.mode==='demo'?'预览券码':'礼券券码';
    dialog(`<h2 id="dialog-title">新春礼券</h2>${image('voucher','hero-prize')}<p>${codeLabel}<br><strong>${escape(r.coupon_code)}</strong></p><button class="gold modal-action" data-act="copy" data-id="${escape(id)}">复制券码</button>`,'small-dialog');
  } else if(r.shipping_status==='SHIPPED') {
    dialog(`<h2 id="dialog-title">配送进度</h2><p>${escape(r.prize_name)}已发货<br>${escape(r.carrier)}<br><strong class="tracking">${escape(r.tracking)}</strong></p>`,'small-dialog');
  } else if(r.shipping_status) {
    dialog(`<h2 id="dialog-title">收货地址</h2><form class="shipping-form" data-shipping="${escape(id)}">
      <p>收货资料仅用于本次奖品寄送。</p>
      <label>收货人<input name="name" autocomplete="shipping name" value="${escape(r.name)}" maxlength="40" required></label>
      <label>手机号<input name="phone" type="tel" autocomplete="shipping tel" value="${escape(r.phone)}" minlength="7" maxlength="24" required></label>
      <label>详细地址<textarea name="address" autocomplete="shipping street-address" minlength="6" maxlength="240" required>${escape(r.address)}</textarea></label>
      <p class="shipping-error" role="alert"></p><button type="submit" class="gold">保存收货信息</button></form>`,'small-dialog shipping-dialog');
  }
}
async function draw() {
  if(state.drawing)return;
  if(state.mode==='wechat' && !state.profile?.authorized){requestProfile();return;}
  if(!state.chances){toast('今日次数已用完，明天再来');return;}
  state.drawing=true;const version=state.routeVersion;const btn=app.querySelector('[data-act="draw"]');btn.disabled=true;
  try {
    const key=sessionStorage.getItem('ram-draw-request')||crypto.randomUUID();sessionStorage.setItem('ram-draw-request',key);
    const r=await api('lottery/draw',{request_id:key});sessionStorage.removeItem('ram-draw-request');state.chances=r.remain_chances;
    state.records=[r,...state.records.filter(v=>v.record_id!==r.record_id)];
    if(version!==state.routeVersion)return;
    const current=((state.angle%360)+360)%360;const target=(360-60*r.slot)%360;
    state.angle+=360*5+(target-current+360)%360;
    app.querySelector('.wheel').style.transform=`rotate(${state.angle}deg)`;app.querySelector('.chance em').textContent=state.chances;
    await new Promise(done=>setTimeout(done,matchMedia('(prefers-reduced-motion: reduce)').matches?120:3900));
    if(version===state.routeVersion){closeModal();result(r);}
  }catch(err){toast(err.message)}finally{btn.disabled=false;state.drawing=false;}
}
async function renderRoute() {
  const version=++state.routeVersion;closeModal();
  if(location.pathname==='/' && !app.querySelector('.home')) home(true);
  try {
    const init=await api('activity/init');if(version!==state.routeVersion)return;
    state.mode=init.mode;state.profile=init.profile;
    const params=new URLSearchParams(location.search), error=params.get('wx_error');
    if (error && init.mode!=='wechat') {params.delete('wx_error');history.replaceState(null,'',location.pathname+(params.size?'?'+params:''));}
    if(init.mode==='wechat' && !init.authenticated){
      const inWechat=/MicroMessenger/i.test(navigator.userAgent);
      if(inWechat && !error){wechatStart('base');return;}
      const message=error==='snapshot'?'请点击微信底部「使用完整服务」后重试':error?'微信授权未完成，可重新授权':'请在微信中打开此活动';
      app.innerHTML=`<div class="fatal">${message}${inWechat?'<p><button data-act="wx-base">重新授权</button></p>':''}</div>`;return;
    }
    if(init.mode==='wechat' && init.authenticated && /MicroMessenger/i.test(navigator.userAgent)){
      document.dispatchEvent(new Event('wechat-authenticated'));
    }
    if(error)toast(error==='snapshot'?'请使用微信完整服务后再试':'授权未完成，可在查看中心重试');
    state.chances=init.remain_chances;state.status=init.activity_status;state.start=init.start_time;state.end=init.end_time;state.day=init.server_day;
    if(location.pathname==='/'){home();return;}
    const data=await api('center/records?tab=prizes');if(version!==state.routeVersion)return;state.records=data.records;
    center();
  }catch(err){if(version===state.routeVersion) app.innerHTML=`<div class="fatal">${escape(err.message)}<p><button data-act="retry">重新加载</button></p></div>`;}
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-act]');if(!b){if(e.target.classList.contains('scrim'))closeModal();return;}
  switch(b.dataset.act){
    case 'wx-info':requestProfile();break;case 'wx-profile':wechatStart('profile');break;case 'wx-base':wechatStart('base');break;
    case 'rules':rules();break;case 'close':closeModal();break;case 'draw':await draw();break;
    case 'center':state.tab='prizes';go('/center');break;case 'back':go('/');break;
    case 'tab':state.tab=b.dataset.tab;center();break;case 'record':showRecord(b.dataset.id);break;case 'retry':renderRoute();break;
    case 'copy':try{await navigator.clipboard.writeText(state.records.find(r=>r.record_id===b.dataset.id).coupon_code);toast('券码已复制')}catch{toast('请长按券码复制')}break;
  }
});
overlay.addEventListener('submit',async e=>{
  const form=e.target.closest('[data-shipping]');if(!form)return;
  e.preventDefault();
  const btn=form.querySelector('button'),error=form.querySelector('.shipping-error');
  btn.disabled=true;error.textContent='';
  try {
    const r=await api('center/shipping',{...Object.fromEntries(new FormData(form)),record_id:form.dataset.shipping});
    state.records=state.records.map(item=>item.record_id===r.record_id?r:item);
    if(!form.isConnected)return;
    closeModal();center();toast('收货信息已保存');
  }catch(err){error.textContent=err.message;}
  finally{btn.disabled=false;}
});
window.addEventListener('popstate',renderRoute);
window.addEventListener('pageshow', event => {if(event.persisted)renderRoute();});
document.addEventListener('keydown',e=>{
  if(!overlay.childElementCount)return;
  if(e.key==='Escape'){closeModal();return;}if(e.key!=='Tab')return;
  const controls=[...overlay.querySelectorAll(focusable)],first=controls[0],last=controls.at(-1);
  if(e.shiftKey && document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey && document.activeElement===last){e.preventDefault();first.focus();}
});
renderRoute();

// Refresh activity boundaries and the free chance even if the H5 stays open overnight.
setInterval(()=>{
  if (location.pathname!=='/' || state.drawing || !state.day || document.hidden) return;
  const now=Date.now()/1000, day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  if (day!==state.day || (state.status==='UPCOMING' && now>=state.start) || (state.status==='ACTIVE' && state.end && now>=state.end)) {
    state.day=null;renderRoute();return;
  }
  const counter=app.querySelector('.chance');
  if (counter && state.status==='UPCOMING') counter.textContent=statusText();
},1000);
