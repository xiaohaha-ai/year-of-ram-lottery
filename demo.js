// GitHub Pages preview: data belongs to this browser and this project only.
const demoKey = 'year-of-ram-lottery:preview:v1';
const demoNames = ['新春礼盒','新春礼券','青瓷茶具','羊年杯','羊年摆件','香薰蜡烛'];
function demoPrize(slot) {
  const id = crypto.randomUUID();
  return {record_id:id,slot,prize_name:demoNames[slot],state:slot===1?'UNUSED':'AWARDED',created_at:new Date().toISOString(),coupon_code:slot===1?'DEMO-'+id.slice(0,8).toUpperCase():null};
}
async function demoApi(path, body) {
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  let saved=JSON.parse(localStorage.getItem(demoKey)||'null');
  if(!saved){saved={day:null,records:[demoPrize(0),demoPrize(1)]};localStorage.setItem(demoKey,JSON.stringify(saved));}
  if(path==='activity/init')return {mode:'demo',remain_chances:Number(saved.day!==today),activity_status:'ACTIVE',server_day:today};
  if(path.startsWith('center/records'))return {records:saved.records};
  if(path==='lottery/draw'){
    if(saved.lastRequest===body.request_id)return {...saved.records[0],remain_chances:0};
    if(saved.day===today)throw Error('今日次数已用完，明天再来');
    const prize=demoPrize(saved.day===null?0:Math.floor(Math.random()*demoNames.length));
    saved.day=today;saved.lastRequest=body.request_id;saved.records.unshift(prize);localStorage.setItem(demoKey,JSON.stringify(saved));
    return {...prize,remain_chances:0};
  }
  throw Error('预览服务暂不可用');
}
