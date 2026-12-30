using System;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

// Health checks only. DNS and the TLS socket must traverse the same NIC.
// Never use the system resolver here: it may be behind a dead primary or TUN.
public static class LinkProbe {
    static void Bind(Socket socket, int index, IPAddress source) {
        socket.SetSocketOption(SocketOptionLevel.IP,(SocketOptionName)31,IPAddress.HostToNetworkOrder(index));
        socket.Bind(new IPEndPoint(source,0));
    }
    static int Word(byte[] b,int i){return (b[i]<<8)|b[i+1];}
    static byte[] Question(string host){
        byte[] id=new byte[2];
        using(var rng=RandomNumberGenerator.Create())rng.GetBytes(id);
        using(var q=new MemoryStream()){
            var header=new byte[]{id[0],id[1],1,0,0,1,0,0,0,0,0,0};
            q.Write(header,0,header.Length);
            foreach(string label in host.TrimEnd('.').Split('.')){
                var bytes=Encoding.ASCII.GetBytes(label);
                if(bytes.Length<1||bytes.Length>63)throw new FormatException();
                q.WriteByte((byte)bytes.Length);
                q.Write(bytes,0,bytes.Length);
            }
            if(q.Length>266)throw new FormatException();
            q.Write(new byte[]{0,0,1,0,1},0,5);
            return q.ToArray();
        }
    }
    static IPAddress Answer(byte[] q,byte[] b,int size){
        if(size<q.Length||Word(b,0)!=Word(q,0)||(Word(b,2)&0xfa0f)!=0x8000||Word(b,4)!=1)return null;
        for(int i=12;i<q.Length;i++)if(q[i]!=b[i])return null;
        int pos=q.Length;
        for(int rr=0;rr<Word(b,6);rr++){
            // Skip the owner name without dereferencing any compression pointer.
            while(true){
                if(pos>=size)return null;
                int n=b[pos++];
                if(n==0)break;
                if((n&192)==192){pos++;break;}
                if(n>63)return null;
                pos+=n;
            }
            if(pos+10>size)return null;
            int len=Word(b,pos+8);
            if(pos+10+len>size)return null;
            if(Word(b,pos)==1&&Word(b,pos+2)==1&&len==4)
                return new IPAddress(new byte[]{b[pos+10],b[pos+11],b[pos+12],b[pos+13]});
            pos+=10+len;
        }
        return null;
    }
    static IPAddress Resolve(int index,IPAddress source,string[] dns,string host){
        IPAddress ip;
        if(IPAddress.TryParse(host,out ip))return ip;
        foreach(string server in dns){
            try{
                using(var s=new Socket(AddressFamily.InterNetwork,SocketType.Dgram,ProtocolType.Udp)){
                    Bind(s,index,source);
                    s.ReceiveTimeout=850;s.SendTimeout=850;
                    s.Connect(IPAddress.Parse(server),53);
                    byte[] q=Question(host),b=new byte[4096];
                    s.Send(q);
                    ip=Answer(q,b,s.Receive(b));
                    if(ip!=null)return ip;
                }
            }catch(SocketException){}catch(FormatException){}
        }
        return null;
    }
    public static Task<bool> DnsWorks(int index,string local,string dns,string host){
        return Task.Run<bool>(() => {
            try{return Resolve(index,IPAddress.Parse(local),new string[]{dns},host)!=null;}
            catch(Exception){return false;}
        });
    }
    public static Task<bool> Start(int index,string local,string[] dns,Uri url){
        return Task.Run<bool>(() => {
            try{
                if(url==null||url.Scheme!="https")return false;
                var source=IPAddress.Parse(local);
                var ip=Resolve(index,source,dns,url.IdnHost);
                if(ip==null)return false;
                using(var client=new TcpClient(AddressFamily.InterNetwork)){
                    Bind(client.Client,index,source);
                    if(!client.ConnectAsync(ip,url.Port).Wait(2000))return false;
                    using(var ssl=new SslStream(client.GetStream(),false))
                        return ssl.AuthenticateAsClientAsync(url.IdnHost).Wait(2200)&&ssl.IsAuthenticated;
                }
            }catch(Exception){return false;}
        });
    }
}
