using System;
using System.Net;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Diagnostics;

// Windows TCP table and EStats. Separate instances handle exact loopback
// proxy clients and non-loopback sockets on active hardware interfaces.
public sealed class LoopbackMeter : IDisposable {
    public static System.Threading.Tasks.Task<string> Closed(){
        return System.Threading.Tasks.Task.Run<string>(()=>Console.ReadLine());
    }
    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(byte[] rows, ref int size, bool sort, int family, int table, uint reserved);
    [DllImport("iphlpapi.dll")]
    static extern uint GetPerTcpConnectionEStats(byte[] row,int type,[Out] byte[] rw,int v,int size,IntPtr ros,int rv,int rs,[Out] byte[] data,int dv,int ds);
    [DllImport("iphlpapi.dll")]
    static extern uint GetPerTcp6ConnectionEStats(byte[] row,int type,[Out] byte[] rw,int v,int size,IntPtr ros,int rv,int rs,[Out] byte[] data,int dv,int ds);
    [DllImport("iphlpapi.dll")]
    static extern uint SetPerTcpConnectionEStats(byte[] row,int type,byte[] rw,int v,int size,int offset);
    [DllImport("iphlpapi.dll")]
    static extern uint SetPerTcp6ConnectionEStats(byte[] row,int type,byte[] rw,int v,int size,int offset);

    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint id);
    // Read one local view. Never send credentials, follow redirects, or connect
    // to a TCP controller. Verify the pipe belongs to the paired proxy PID.
    public static string Connections(int server){
        var watch=Stopwatch.StartNew();
        try{
            int attempts=0;
            foreach(string path in System.IO.Directory.GetFiles(@"\\.\pipe\")){
                var leaf=path.Substring(9);
                if(!System.Text.RegularExpressions.Regex.IsMatch(leaf,@"^(?:verge-mihomo|mihomo|clash-meta)(?:-[A-Za-z0-9._-]{1,160})?$"))continue;
                if(++attempts>8||watch.ElapsedMilliseconds>300)break;
                using(var pipe=new System.IO.Pipes.NamedPipeClientStream(".",leaf,System.IO.Pipes.PipeDirection.InOut,
                    System.IO.Pipes.PipeOptions.Asynchronous,System.Security.Principal.TokenImpersonationLevel.Anonymous)){
                    pipe.Connect(60);
                    uint owner;
                    if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out owner)||owner!=server)continue;
                    byte[] request=System.Text.Encoding.ASCII.GetBytes("GET /connections HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n");
                    if(!pipe.WriteAsync(request,0,request.Length).Wait(100))return null;
                    using(var mem=new System.IO.MemoryStream()){
                        byte[] buf=new byte[16384];
                        while(watch.ElapsedMilliseconds<650&&mem.Length<4194304){
                            var task=pipe.ReadAsync(buf,0,buf.Length);
                            if(!task.Wait(200))return null;
                            if(task.Result==0)break;
                            mem.Write(buf,0,task.Result);
                        }
                        if(mem.Length>=4194304)return null;
                        string text=System.Text.Encoding.UTF8.GetString(mem.ToArray());
                        int pos=text.IndexOf("\r\n\r\n",StringComparison.Ordinal);
                        if(pos<0||!text.StartsWith("HTTP/1.")||text.Substring(8,5)!=" 200 ")return null;
                        return text.Substring(pos+4);
                    }
                }
            }
        }catch{}
        return null;
    }
    sealed class Pair {
        public int src, dst, pid;
        public byte[] row;
        public bool six;
        public string local,remote;
        public string Key { get {return src+"/"+dst+"/"+six+"/"+local+"/"+remote;} }
        public string Reverse { get {return dst+"/"+src+"/"+six+"//";} }
        public uint Set(byte on) {
            var flag=new byte[]{on};
            return six ? SetPerTcp6ConnectionEStats(row,1,flag,0,1,0) : SetPerTcpConnectionEStats(row,1,flag,0,1,0);
        }
        public uint Read(byte[] rw,byte[] data) {
            return six ? GetPerTcp6ConnectionEStats(row,1,rw,0,1,IntPtr.Zero,0,0,data,0,data.Length) :
                         GetPerTcpConnectionEStats(row,1,rw,0,1,IntPtr.Zero,0,0,data,0,data.Length);
        }
    }
    static int Port(byte[] b,int at) {return 256*b[at]+b[at+1];}
    static bool Loop(byte[] b,int at,bool six) {
        if (!six) return BitConverter.ToUInt32(b,at)==0x0100007f;
        for(int i=0;i<15;i++) if (b[at+i]!=0) return false;
        return b[at+15]==1;
    }
    public sealed class SocketRow {
        public int server,src,port;
        public string remote;
    }
    public static SocketRow[] Uplinks(int[] servers){
        var rows=new List<SocketRow>();
        var owners=new HashSet<int>(servers);
        if(owners.Count!=0){
            Table(false,owners,rows);
            Table(true,owners,rows);
        }
        return rows.ToArray();
    }
    static Dictionary<string,Pair> Table(bool six,HashSet<int> owners=null,List<SocketRow> remote=null,HashSet<string> addresses=null,List<Listener> listening=null) {
        var pairs=new Dictionary<string,Pair>();
        int size=0;
        byte[] b=null;
        for(int retry=0;retry<4;retry++){
            uint error=GetExtendedTcpTable(b,ref size,false,six?23:2,5,0);
            if(error==0) break;
            if(error!=122 || size<4 || size>33554432 || retry==3) throw new InvalidOperationException();
            b=new byte[size+1024]; size=b.Length;
        }
        if(b==null)return pairs;
        int count=BitConverter.ToInt32(b,0),len=six?56:24;
        if(count<0||count>(b.Length-4)/len)throw new InvalidOperationException();
        for(int i=0,at=4;i<count;i++,at+=len){
            int state=BitConverter.ToInt32(b,at+(six?48:0));
            if(state!=5){
                if(state==2&&listening!=null&&listening.Count<1024){
                    bool wildcard=true;
                    for(int j=0;j<(six?16:4);j++)if(b[at+(six?0:4)+j]!=0){wildcard=false;break;}
                    if(wildcard||(!six&&Loop(b,at+4,false)))
                        listening.Add(new Listener{pid=BitConverter.ToInt32(b,at+len-4),port=Port(b,at+(six?20:8)),six=six});
                }
                continue;
            }
            if(owners!=null){
                int id=BitConverter.ToInt32(b,at+len-4);
                if(remote.Count>=4096||!owners.Contains(id))continue;
                byte[] bytes=new byte[six?16:4];
                Buffer.BlockCopy(b,at+(six?24:12),bytes,0,bytes.Length);
                var ip=new IPAddress(bytes);
                if(ip.IsIPv4MappedToIPv6)ip=ip.MapToIPv4();
                if(IPAddress.IsLoopback(ip))continue;
                remote.Add(new SocketRow{server=id,remote=ip.ToString(),src=Port(b,at+(six?20:8)),port=Port(b,at+(six?44:16))});
                continue;
            }
            string local=null,dest=null;
            if(addresses==null){
                if(!Loop(b,at+(six?0:4),six)||!Loop(b,at+(six?24:12),six))continue;
            }else{
                byte[] bytes=new byte[six?16:4];
                Buffer.BlockCopy(b,at+(six?0:4),bytes,0,bytes.Length);
                var ip=new IPAddress(bytes);
                if(ip.IsIPv4MappedToIPv6)ip=ip.MapToIPv4();
                local=ip.ToString();
                if(IPAddress.IsLoopback(ip)||!addresses.Contains(local))continue;
                Buffer.BlockCopy(b,at+(six?24:12),bytes,0,bytes.Length);
                ip=new IPAddress(bytes);
                if(ip.IsIPv4MappedToIPv6)ip=ip.MapToIPv4();
                dest=ip.ToString();
                if(IPAddress.IsLoopback(ip)||addresses.Contains(dest))continue;
            }
            var p=new Pair{six=six,local=local,remote=dest,src=Port(b,at+(six?20:8)),dst=Port(b,at+(six?44:16)),
                           pid=BitConverter.ToInt32(b,at+len-4),row=new byte[len-4]};
            if(six){p.row[0]=5;Buffer.BlockCopy(b,at,p.row,4,48);}
            else Buffer.BlockCopy(b,at,p.row,0,20);
            pairs[p.Key]=p;
        }
        return pairs;
    }
    public sealed class Flow {
        public int pid,server,src,port;
        public string client,proxy;
        public bool six;
        public ulong? tx,rx;
        public uint status;
    }
    Dictionary<string,Pair> enabled=new Dictionary<string,Pair>();
    // In Windows PowerShell, querying ProcessName on individual processes
    // repeatedly enumerates the system. One snapshot per tick, never reuse
    // a name across ticks (Windows can recycle process IDs).
    static Dictionary<int,string> ProcessNames(){
        var names=new Dictionary<int,string>();
        try{
            foreach(var p in Process.GetProcesses()){
                try {names[p.Id]=p.ProcessName;} catch {}
                finally {p.Dispose();}
            }
        }catch {}
        return names;
    }
    static string Name(int id, Dictionary<int,string> names){
        string name;
        return names.TryGetValue(id,out name)?name:"-";
    }
    uint Counters(Pair p,out ulong? tx,out ulong? rx){
        var rw=new byte[1];var data=new byte[96];
        uint error=p.Read(rw,data);
        if(error==0&&rw[0]==0){
            error=p.Set(1);
            if(error==0){enabled[p.Key]=p;error=p.Read(rw,data);}
        }
        tx=rx=null;
        if(error==0&&rw[0]!=0){tx=BitConverter.ToUInt64(data,0);rx=BitConverter.ToUInt64(data,16);}
        return error;
    }
    public sealed class NativeFlow {
        public string app,local,remote;
        public bool overlay;
        public int pid,src,port;
        public ulong? tx,rx;
    }
    public sealed class Listener { public int pid,port;public string app;public bool six; }
    public List<Listener> Listeners=new List<Listener>();
    HashSet<string> hardware;
    static HashSet<string> HardwareAddresses(int[] indices){
        var result=new HashSet<string>();
        var ids=new HashSet<int>(indices);
        foreach(var nic in System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces()){
            if(nic.OperationalStatus!=System.Net.NetworkInformation.OperationalStatus.Up)continue;
            try{
                var props=nic.GetIPProperties();
                var v4=nic.Supports(System.Net.NetworkInformation.NetworkInterfaceComponent.IPv4)?props.GetIPv4Properties():null;
                var v6=nic.Supports(System.Net.NetworkInformation.NetworkInterfaceComponent.IPv6)?props.GetIPv6Properties():null;
                if(!(v4!=null&&ids.Contains(v4.Index))&&!(v6!=null&&ids.Contains(v6.Index)))continue;
                foreach(var addr in props.UnicastAddresses){
                    var ip=addr.Address;
                    if(!IPAddress.IsLoopback(ip))result.Add(new IPAddress(ip.GetAddressBytes()).ToString());
                }
            }catch(System.Net.NetworkInformation.NetworkInformationException){}
        }
        return result;
    }
    public NativeFlow[] Direct(int[] indices,int router,int engine,int[] meshIndices){
        Listeners.Clear();hardware=HardwareAddresses(indices);
        var mesh=HardwareAddresses(meshIndices);
        hardware.UnionWith(mesh);
        var names=ProcessNames();
        var result=new List<NativeFlow>();
        foreach(bool six in new bool[]{false,true}){
            var table=Table(six,null,null,hardware,Listeners);
            foreach(var entry in Listeners)entry.app=Name(entry.pid,names);
            foreach(string k in new List<string>(enabled.Keys)){
                var prev=enabled[k]; if(prev.six!=six)continue;
                Pair current;
                if(!table.TryGetValue(k,out current)||current.pid!=prev.pid)enabled.Remove(k);
            }
            foreach(var p in table.Values){
                if(p.pid<=0||p.pid==engine||p.pid==router)continue;
                var app=Name(p.pid,names);
                if(String.Equals(app,"tailscaled",StringComparison.OrdinalIgnoreCase))continue;
                var f=new NativeFlow{overlay=mesh.Contains(p.local),app=app,local=p.local,remote=p.remote,pid=p.pid,src=p.src,port=p.dst};
                Counters(p,out f.tx,out f.rx);
                result.Add(f);
                if(result.Count>=2048)return result.ToArray();
            }
        }
        return result.ToArray();
    }
    public Flow[] Poll(int[] ports4,int[] ports6,bool test){
        var result=new List<Flow>();
        var names=ProcessNames();
        foreach(bool six in new bool[]{false,true}){
            var ports=six?ports6:ports4;
            var table=Table(six);
            foreach(string k in new List<string>(enabled.Keys)){
                var prev=enabled[k]; if(prev.six!=six)continue;
                Pair now;
                bool same=table.TryGetValue(k,out now)&&now.pid==prev.pid;
                if(same&&Array.IndexOf(ports,prev.dst)>=0)continue;
                if(same)prev.Set(0);
                enabled.Remove(k);
            }
            foreach(var p in table.Values){
                if(Array.IndexOf(ports,p.dst)<0||p.pid<=0)continue;
                Pair q;
                if(!table.TryGetValue(p.Reverse,out q)||q.pid<=0||(!test&&p.pid==q.pid))continue;
                var f=new Flow{pid=p.pid,server=q.pid,src=p.src,port=p.dst,six=six,client=Name(p.pid,names),proxy=Name(q.pid,names)};
                f.status=Counters(p,out f.tx,out f.rx);
                result.Add(f);
                if(result.Count>=2048)return result.ToArray();
            }
        }
        return result.ToArray();
    }
    public void Dispose(){
        foreach(bool six in new bool[]{false,true}){
            var table=Table(six,null,null,hardware);
            foreach(var p in enabled.Values){
                Pair current;
                if(p.six==six&&table.TryGetValue(p.Key,out current)&&current.pid==p.pid)p.Set(0);
            }
        }
        enabled.Clear();
    }
}
