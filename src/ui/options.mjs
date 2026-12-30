import {choices,defaults,standard,failText,modeText} from '../runtime/settings.mjs';
const label=target=>target==='local'?'本机':target;
const choose=(key,title,values,current,make,hint)=>({
  key,title,value:make(current).value,hint,
  menu:values.map(value=>({...make(value),key:String(value),current:value===current}))
});
const titleFor={adaptive:'公网 TCP 路径学习',origins:'代理来源计量',upFloor:'上传最小量程',downFloor:'下载最小量程',barFloor:'占比条最小量程',
  height:'曲线高度',seconds:'历史时长',wheel:'滚轮步长',idle:'显示空闲连接',linked:'上下行共用量程',
  remote:'远控进程直连',transfer:'文件传输优先本机',learned:'使用已学习的直连'};
export const scaleLabel=v=>v===0?'自动':v<1?(v*1024)+' KB/s':v+' MB/s';
function optionText(key,value){
  if(key.endsWith('Floor'))return scaleLabel(value);
  if(typeof value==='boolean')return value?'开启':'关闭';
  if(key==='seconds')return value+' 秒';
  if(key==='wheel')return value+' 行 / 格';
  return value?value+' 行':'自适应';
}
const policyItem=(key,data,value,hint)=>({value,hint,action:'policy',id:{key,...data},confirm:true});
export function options(s){
  const p={...defaults,...s.pool},out=[];
  for(const key of ['ip4','ip6']){
    const ipv4=key==='ip4',family=ipv4?'IPv4':'IPv6';
    const rule=p[key]||standard();
    const exits=(ipv4?p.options4:p.options6)||[];
    const modes=[
      policyItem(key,{mode:'auto'},'按目标分流','不同目标可用不同出口，同一目标优先复用路径'),
      policyItem(key,{mode:'whole'},'整机自动','该地址族的普通新连接共用自动选出的一个出口'),
      ...exits.map(target=>policyItem(key,{mode:'fixed',target},'固定 '+label(target),
        target==='local'?'本机物理网络':'优先通过 '+target+' 的物理网络转发'))
    ];
    out.push({key,title:family+' 路由模式',value:modeText(rule),
      hint:exits.length?'分流 / 整机自动 / 固定某个可用出口':'尚无该地址族的可用出口，固定选项会在实测通过后出现',
      menu:modes.map((m,i)=>({...m,key:String(i),current:m.value===modeText(rule)}))});
    out.push(choose('fail'+key,family+' 固定失效',Object.keys(failText),rule.fail,v=>
      policyItem(key,{fail:v},failText[v],{auto:'自动选一个可用出口，原出口恢复后切回',
        local:'仅退回本机，若本机也不可用则阻断',block:'固定出口不可用时，阻断该族受管新连接'}[v]),'独立保存，仅在固定模式下生效'));
  }
  const option=(key,hint,confirm=false)=>choose(key,titleFor[key],choices[key],p[key],v=>({
    value:optionText(key,v),action:'option',id:{key,value:v},confirm,hint}),hint);
  const ports=s.detail?.ports?.rules||[],current=s.detail?.ports?.system;
  const apps=s.exceptions?.apps||[],nets=s.exceptions?.nets||[];
  const link=s.linkPlan||{};
  out.push(
    {key:'scanLinks',title:'检测多网卡',value:link.busy?'检测中':'开始检测',action:'scanLinks',
      hint:link.text||'逐卡测试控制端与四个公网目标。保留 Windows 默认路由优先级'},
    ...(link.canApply?[{key:'applyLinks',title:'应用主备并重载',value:link.text,action:'applyLinks',confirm:true,
      hint:link.text+'   仅故障时临时调整跃点数，复核通过后会短暂重连'}]:[]),
    ...(link.rows||[]).map(r=>({key:'link/'+r.name,title:'  '+r.name,value:r.ok+'/'+r.total+'   '+(r.ready?'可用':'不稳定'),
      hint:'TLS 中位 '+(r.median??'-')+' ms   P90 '+(r.p90??'-')+' ms   接收协商 '+r.rate+' Mbps'})),
    option('adaptive','按目标学习首响和失败。固定模式仅在允许其他出口时按失败换路，X 可清空历史',true),
    option('upFloor','自动或指定下限，超出按 1 / 5 / 10 / 20 / 30 MB/s 等档位扩展'),
    option('downFloor','自动或指定下限，超出按 1 / 5 / 10 / 20 / 30 MB/s 等档位扩展'),
    option('barFloor','自动按总速率绘制，或指定下限。百分数始终显示真实占比'),
    option('height','窗口过矮时自动压缩，保留操作区'),
    option('seconds','按所选时间段显示最近的流量曲线'),
    option('linked','用较大的上限绘制两张图，便于比较'),
    option('wheel','每个滚轮刻度移动的行数'),
    option('origins','仅展开本机代理时，每 2 秒读取 TCP 入口字节。收起后停止，不写入历史',true),
    option('idle','关闭后隐藏本次采样中没有字节变化的行'),
    option('remote',(s.remoteApps||[]).join(' / ')||'本机没有预配置的远控进程',true),
    option('transfer','SSH、SFTP、rsync 及已配置传输端口优先直连',true),
    option('learned','对已学习目标优先本机，禁用时保留记录',true),
    {key:'portApp',title:'添加进程代理',value:current?'系统 '+current.kind.toUpperCase()+':'+current.port:'HTTP / SOCKS5',editor:'portApp',
      hint:'输入程序名后，A 固定当前系统端口，H 或 S 手填。失效阻断，确认后重载'},
    {key:'portList',title:'管理进程代理',value:ports.length+' 个 / 阻断 '+ports.filter(p=>!p.available).length,
      hint:'仅本机受管流量。HTTP 阻断 UDP。选择规则后确认移除',
      menu:ports.map(p=>({key:p.exe,value:p.exe+' / '+p.kind.toUpperCase()+':'+p.port,action:'port',
        id:{exe:p.exe,remove:true},confirm:true,
        hint:(p.loop?'回环阻断':p.available?'监听 '+p.app:'离线阻断')+'    确认后移除规则并重载'}))},
    {key:'net',title:'添加直连地址',value:'IP / CIDR',editor:'net',hint:'输入 IPv4、IPv6 或网络前缀，也可在连接页按 I'},
    {key:'app',title:'添加直连进程',value:'进程名.exe',editor:'app',hint:'按可执行文件名匹配，也可在流量页选中本机应用按 D'},
    {key:'direct',title:'管理手动直连',value:apps.length+' 进程 / '+nets.length+' 地址',
      hint:'选择要删除的规则，内网和系统管理通道保持原设置',
      menu:[...apps.map(value=>({kind:'app',value})),...nets.map(value=>({kind:'net',value}))].map(r=>({
        key:r.kind+r.value,value:r.value,action:'exception',id:{...r,remove:true},confirm:true,
        hint:'从本机删除这条直连规则'}))},
    {key:'pause',title:'恢复暂停的出口',value:(p.paused?.length||0)+' 个',hint:'在出口页按 E 暂停单个设备',
      menu:(p.paused||[]).map(id=>({key:id,value:id,id,action:'pause',confirm:true,hint:'重新允许该出口参与选路'}))},
    {key:'probe',title:'检测可用出口',value:'R',action:'probe',hint:'请求实测，沿用探测限频'},
    {key:'clear',title:'清除 TCP 路径历史',value:(s.web?.table?.length||0)+' 条',action:'clear',confirm:true,hint:'清除本机全部网络的 TCP 路径历史与回退缓存'},
    {key:'displayDefaults',title:'还原显示设置',value:'默认值',action:'displayDefaults',confirm:true,hint:'保留路由、直连和暂停列表'},
    {key:'reset',title:'恢复自动分流',value:'IPv4 + IPv6',action:'reset',confirm:true,hint:'解除固定，恢复暂停的出口，保留显示和直连设置'}
  );
  return out;
}
export function chooseOption(u,item,dispatch){
  if(!item||!item.menu&&!item.action&&!item.editor)return;
  if(item.editor){
    u.editor={kind:item.editor,title:item.title,text:''};
    return;
  }
  if(item.menu){
    if(!item.menu.length){u.notice='暂无条目';u.noticeUntil=Date.now()+2000;return}
    u.menu=item;u.parent={index:u.index,offset:u.offset,pin:item.key};
    u.query='';u.index=Math.max(0,item.menu.findIndex(x=>x.current));
    u.pin=null;u.offset=0;u.selected=null;
    return;
  }
  const title=u.menu?.title||item.title;
  const label=item.action==='clear'?item.hint:item.action==='port'?'重载并移除进程代理 '+item.value:item.action==='exception'?'删除直连 '+item.value:
    title+(u.menu||item.action==='applyLinks'?' / '+item.value:'');
  if(u.menu)back(u);
  const command={action:item.action,id:item.id,label};
  if(item.confirm)u.prompt=command;
  else dispatch(command);
}
export function back(u){
  Object.assign(u,u.parent,{menu:null,parent:null,selected:null,query:''});
}
