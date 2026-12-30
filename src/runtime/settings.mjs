// Shared option ranges for the console and the worker. Never accept arbitrary
// outbound names or paths from UI messages.
export const floorChoices=[0,0.125,0.25,0.5,1,2,5,10,20,30,40,50,60,70,80,90,100,250,500,1000];
export const choices={
  upFloor:floorChoices,downFloor:floorChoices,barFloor:floorChoices,
  seconds:[30,60,120,300],height:[0,1,2,3,4,5,6,8],wheel:[1,2,3,5],
  adaptive:[true,false],origins:[false,true],linked:[false,true],idle:[true,false],remote:[true,false],transfer:[true,false],learned:[true,false]
};
export const defaults={upFloor:1,downFloor:1,barFloor:1,seconds:60,height:0,wheel:1,
  adaptive:true,origins:false,linked:false,idle:true,remote:true,transfer:true,learned:true};
export const failures=['auto','local','block'];
export const strategies=['auto','whole','fixed'];
export const validAlias=n=>typeof n==='string'&&/^[a-z][a-z0-9-]{0,15}$/.test(n);
export const standard=()=>({mode:'auto',target:'local',fail:'auto'});
export function normalize(data={}){
  const invalid=()=>{throw Error('Invalid pool policy')};
  if(!data||typeof data!=='object'||Array.isArray(data))invalid();
  const state={...defaults,paused:[]};
  for(const [key,range] of Object.entries(choices)){
    if(data[key]===undefined)continue;
    if(!range.includes(data[key]))invalid();
    state[key]=data[key];
  }
  if(data.paused!==undefined){
    if(!Array.isArray(data.paused)||!data.paused.every(validAlias))invalid();
    state.paused=[...new Set(data.paused)];
  }
  if(![undefined,'auto','local','whole','fixed','mixed'].includes(data.mode))invalid();
  for(const key of ['ip4','ip6']){
    const p=data[key]??(data.mode==='local'?{mode:'fixed',target:'local',fail:'local'}:standard());
    if(!strategies.includes(p.mode)||!validAlias(p.target)||!failures.includes(p.fail))invalid();
    state[key]={mode:p.mode,target:p.target,fail:p.fail};
  }
  state.mode=state.ip4.mode===state.ip6.mode?state.ip4.mode:'mixed';
  return state;
}
export function change(state,action,id,available){
  let x={...state};
  if(action==='reset')x={...state,paused:[],ip4:standard(),ip6:standard()};
  else if(action==='displayDefaults'){
    for(const key of Object.keys(choices))if(!['remote','transfer','learned','adaptive','origins'].includes(key))x[key]=defaults[key];
  }else if(action==='option'&&id&&Object.hasOwn(choices,id.key)&&choices[id.key].includes(id.value)){
    x[id.key]=id.value;
  }else if(action==='pause'&&validAlias(id)&&id!=='local'){
    if([x.ip4,x.ip6].some(p=>p.mode==='fixed'&&p.target===id))throw Error('pinned');
    x.paused=x.paused.includes(id)?x.paused.filter(n=>n!==id):[...x.paused,id];
  }else if(action==='policy'&&['ip4','ip6'].includes(id?.key)){
    const {key,mode,target,fail}=id;
    if(fail!==undefined&&failures.includes(fail))x[key]={...x[key],fail};
    else if(strategies.includes(mode)){
      if(mode==='fixed'&&(!validAlias(target)||x.paused.includes(target)||!available(key,target)))throw Error('unavailable');
      x[key]={...x[key],mode,target:mode==='fixed'?target:'local'};
    }else throw Error('invalid');
  }else throw Error('invalid');
  return normalize(x);
}
export function modeText(p,self='本机'){
  if(!p||p.mode==='auto')return '按目标分流';
  if(p.mode==='whole')return '整机自动';
  return '固定 '+(p.target==='local'?self:p.target);
}
export const failText={auto:'其他可用出口',local:'仅退本机',block:'严格阻断'};
